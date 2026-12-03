# Моя карта здоровья

Локальная карта здоровья. Записи, документы и PDF хранятся в зашифрованной базе SQLCipher.

## Подготовка на Windows

1. Установи Node.js 24 и PowerShell 7.
2. Подготовь Windows-сборку [SQLCipher 4.21.0 Community Edition](https://github.com/sqlcipher/sqlcipher/tree/v4.21.0). Для сборки из исходников следуй разделу о компиляции в документации проекта. Если сборка использует DLL, оставь их рядом с `sqlcipher.exe`.

### Создание пустой базы

Если у тебя уже есть зашифрованная база SQLCipher, переходи к запуску. Для новой базы замени вымышленные пути в примере на свои и выполни блок в PowerShell 7. Выбери папку за пределами проекта. Пароль вводится со скрытием символов, существующий файл сохраняется.

```powershell
$cipherExe = 'C:\Tools\SQLCipher\sqlcipher.exe'
$database = 'C:\LocalData\HealthCard\health.db'

$version = & $cipherExe -batch -bail -noinit ':memory:' 'PRAGMA cipher_version;'
if ($LASTEXITCODE -ne 0 -or $version -ne '4.21.0 community') {
    throw 'Проверь путь и версию SQLCipher Community Edition.'
}

$password = Read-Host 'Пароль новой базы' -MaskInput
try {
    if (!$password -or $password -match '[\x00\r\n]') { throw 'Введи непустой пароль в одну строку.' }
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($database))
    [IO.File]::Open($database, [IO.FileMode]::CreateNew).Dispose()
    try {
        $sql = "PRAGMA key = '" + $password.Replace("'", "''") + "'; PRAGMA user_version = 1;"
        $sql | & $cipherExe -batch -bail -noinit -ifexists $database 2>$null | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'SQLCipher не смог создать базу.' }
    } catch {
        [IO.File]::Delete($database)
        throw
    }
} finally {
    Remove-Variable password, sql -ErrorAction SilentlyContinue
}
```

`PRAGMA user_version` записывает служебную страницу и оставляет базу без таблиц и записей.

## Запуск и разблокировка

1. В папке проекта создай файл `.env.local` и укажи свои пути к базе и SQLCipher:

   ```dotenv
   HEALTH_CARD_DB='C:\LocalData\HealthCard\health.db'
   HEALTH_CARD_SQLCIPHER='C:\Tools\SQLCipher\sqlcipher.exe'
   ```

2. Из папки проекта выполни `node serve.mjs` и открой [http://127.0.0.1:8127/](http://127.0.0.1:8127/).
3. Введи пароль на экране «Разблокировать карту». После перезагрузки страницы или 30 минут без обращений к базе пароль нужно ввести снова. Сервер останавливается сочетанием Ctrl+C.

При первом открытии сервер читает базу. При первом сохранении он добавляет таблицу карты. Остальные таблицы и их содержимое сохраняются. Повторные анализы и приёмы остаются в разделе напоминаний.

Пароль вводится только на экране разблокировки и хранится в памяти на время локального сеанса. Базу, документы, резервные копии и `.env.local` держи вне Git. Если в прежней версии были записи в браузере, их можно экспортировать в зашифрованную копию `.healthcard` из прежней версии. Восстановление копии заменяет записи карты в рабочей базе после подтверждения.
