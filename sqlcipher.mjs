import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { resolve } from "node:path";

const bodyLimit = 128 * 1024 * 1024;
const sessionLifetime = 30 * 60 * 1000;
const table = "health_card_state_v1";

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function reply(response, status, data) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(data));
}

async function readJson(request, limit) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) {
      request.resume();
      throw new ApiError(413, "Слишком много данных для одной операции сохранения.");
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ApiError(400, "Не удалось прочитать запрос карты.");
  }
}

function query(executable, args, sql) {
  return new Promise((resolve, reject) => {
    const process = spawn(executable, ["-batch", "-bail", "-noinit", ...args], {
      windowsHide: true, timeout: 60000,
    });
    const output = [];
    let length = 0;
    let errors = "";
    process.stdout.on("data", chunk => {
      length += chunk.length;
      if (length > bodyLimit * 2) process.kill();
      else output.push(chunk);
    });
    process.stderr.setEncoding("utf8");
    process.stderr.on("data", chunk => { if (errors.length < 8192) errors += chunk; });
    process.stdin.on("error", () => {});
    process.on("error", () => reject(new ApiError(503, "Не удалось запустить SQLCipher. Проверь путь к sqlcipher.exe и его DLL.")));
    process.on("close", code => {
      if (code === 0) return resolve(Buffer.concat(output).toString("utf8").trim());
      if (/file is not a database|HMAC verification failed/i.test(errors)) {
        return reject(new ApiError(423, "Пароль не подошёл или зашифрованная база повреждена."));
      }
      if (/database is locked|database is busy/i.test(errors)) {
        return reject(new ApiError(409, "База занята. Повтори попытку через несколько секунд."));
      }
      reject(new ApiError(503, "SQLCipher не смог прочитать или записать базу. Проверь доступ к файлу и свободное место."));
    });
    process.stdin.end(sql);
  });
}

async function checkEncryptedFile(database) {
  let file;
  try {
    file = await open(database, "r");
    const header = Buffer.alloc(16);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    if (bytesRead !== 16 || header.equals(Buffer.from("SQLite format 3\0"))) {
      throw new ApiError(503, "Файл пуст или имеет незашифрованный заголовок SQLite. Нужна существующая база SQLCipher.");
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, error.code === "ENOENT"
      ? "Файл базы не найден. Проверь HEALTH_CARD_DB и перезапусти сервер."
      : "Файл базы недоступен. Проверь права на файл и папку.");
  } finally {
    await file?.close();
  }
}

export function createCardApi({ executable, database, onUnlock }) {
  const sessions = new Map();
  let versionCheck;
  const dbPath = database && resolve(database);
  const run = async (password, sql, write = false) => {
    if (!dbPath) throw new ApiError(503, "Укажи путь к существующей базе в HEALTH_CARD_DB и перезапусти сервер.");
    await checkEncryptedFile(dbPath);
    const key = "PRAGMA key = '" + password.replaceAll("'", "''") + "';";
    return query(executable, ["-ifexists", ...(write ? [] : ["-readonly"]), dbPath],
      key + "\nPRAGMA trusted_schema = OFF;\n.timeout 3000\n" + sql + "\n");
  };
  const load = async password => {
    const output = await run(password, `BEGIN;
      SELECT count(*) FROM sqlite_schema WHERE name = '${table}' AND type = 'table';
      COMMIT;`);
    if (output === "ok\n0" || output === "ok\r\n0") return { revision: "", state: null };
    const row = (await run(password, `SELECT revision || ':' || payload FROM ${table} WHERE id = 1;`))
      .split(/\r?\n/)[1];
    if (!row) return { revision: "", state: null };
    try {
      const [revision, payload] = row.split(":");
      return { revision, state: JSON.parse(Buffer.from(payload, "base64").toString("utf8")) };
    } catch {
      throw new ApiError(503, "Сохранённые данные карты не удалось прочитать.");
    }
  };
  const sweep = setInterval(() => {
    for (const [token, session] of sessions) {
      if (Date.now() >= session.expires) sessions.delete(token);
    }
  }, 60000);
  sweep.unref();

  return async (request, response, origin) => {
    const path = request.url;
    const method = request.method;
    try {
      if (request.headers["x-health-card"] !== "1" ||
          (request.headers.origin && request.headers.origin !== origin) ||
          (method !== "GET" && request.headers.origin !== origin)) {
        throw new ApiError(403, "Открой карту по локальному адресу сервера.");
      }
      if (path === "/api/unlock" && method === "POST") {
        const { password } = await readJson(request, 16384) ?? {};
        if (typeof password !== "string" || !password.length || /[\0\r\n]/.test(password)) {
          throw new ApiError(400, "Введи пароль базы в одну строку.");
        }
        versionCheck ??= query(executable, [":memory:"], "PRAGMA cipher_version;\n")
          .then(version => {
            if (version !== "4.21.0 community") throw new ApiError(503, "Требуется SQLCipher 4.21.0 Community Edition.");
          }).catch(error => {
            versionCheck = undefined;
            throw error;
          });
        await versionCheck;
        const card = await load(password);
        const token = randomUUID();
        sessions.set(token, { password, expires: Date.now() + sessionLifetime });
        onUnlock?.();
        return reply(response, 200, { token, ...card });
      }
      const token = request.headers.authorization?.replace(/^Bearer /, "");
      const session = sessions.get(token);
      if (!session || Date.now() >= session.expires) {
        sessions.delete(token);
        throw new ApiError(423, "База закрыта. Введи пароль, чтобы разблокировать карту.");
      }
      if (path === "/api/lock" && method === "POST") {
        sessions.delete(token);
        return reply(response, 200, {});
      }
      session.expires = Date.now() + sessionLifetime;
      if (path === "/api/state" && method === "GET") {
        return reply(response, 200, await load(session.password));
      }
      if (path === "/api/state" && method === "PUT") {
        const { revision, state } = await readJson(request, bodyLimit) ?? {};
        if (typeof revision !== "string" || !/^(?:[0-9a-f-]{36})?$/.test(revision) ||
            state?.version !== 1 || !["doctors", "visits", "documents", "reminders"].every(key => Array.isArray(state[key]))) {
          throw new ApiError(400, "Некорректный формат карты.");
        }
        if (sessions.get(token) !== session || Date.now() >= session.expires) {
          throw new ApiError(423, "База закрыта. Разблокируй карту перед сохранением.");
        }
        const payload = Buffer.from(JSON.stringify(state)).toString("base64");
        const next = randomUUID();
        const output = await run(session.password, `BEGIN IMMEDIATE;
          CREATE TABLE IF NOT EXISTS ${table} (
            id INTEGER PRIMARY KEY CHECK(id = 1),
            revision TEXT NOT NULL,
            payload TEXT NOT NULL
          );
          INSERT INTO ${table} (id, revision, payload)
            SELECT 1, '${next}', '${payload}'
            WHERE '${revision}' = '' OR EXISTS (SELECT 1 FROM ${table} WHERE id = 1 AND revision = '${revision}')
          ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, payload = excluded.payload
            WHERE ${table}.revision = '${revision}';
          SELECT changes();
          COMMIT;`, true);
        if (output.split(/\r?\n/).at(-1) !== "1") {
          throw new ApiError(409, "Карта изменилась в другой вкладке. Повтори сохранение.");
        }
        return reply(response, 200, { revision: next });
      }
      throw new ApiError(404, "Действие недоступно.");
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 503;
      reply(response, status, { message: error instanceof ApiError ? error.message : "База недоступна. Проверь локальный сервер и SQLCipher." });
    }
  };
}
