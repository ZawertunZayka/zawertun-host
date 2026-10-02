# Net2FTP для проектов Zawertun Host: изолированная интеграция

## Цель и согласованные ограничения

Добавить пользователю браузерный Net2FTP для файлов выбранного проекта, не заменяя текущий файловый менеджер и не меняя существующую аутентификацию SFTP по SSH-ключу. Net2FTP запускается только по запросу и показывается только в sandboxed iframe на same-origin пути панели. Он не получает Docker socket, host shell, host filesystem, доступ к другим проектам или публичный порт. Доступ к каждому HTTP-запросу проверяют существующая сессия платформы и разрешение проекта `sftp`.

Платформенный интерфейс остаётся польским и соблюдает `zawertun-professional-ui`. Существующие API, ownership/member permissions, Caddy/Cloudflare Tunnel и маршруты проектов сохраняют поведение.

## Состояние текущей интеграции и техническое ограничение

- SFTP каждого Docker-проекта — отдельный контейнер `zh-sftp-<project-id>` с chroot на `/srv`, `internal-sftp`, доступом только к файлам этого проекта и авторизацией публичным SSH-ключом. Парольный вход выключен; текущий порт привязан к loopback хоста.
- Исследованный публичный архив Net2FTP 1.4b содержит код марта 2021 года. В его SSH/SFTP ветке создаётся `phpseclib3\Net\SFTP`, после чего используется вход по имени пользователя и паролю. Штатного пути загрузки SSH private key в этой ветке не найдено.
- Настройки исследованного Net2FTP по умолчанию разрешают `ALL` FTP-серверов и портов. Такая конфигурация неприемлема: она допускает подключение к произвольным адресам и создаёт SSRF.
- Известный advisory Synacktiv относится к Net2FTP 1.3 и более ранним версиям; он не является доказательством безопасности 1.4b. До использования нужно проверить обработку ZIP/TAR и временные каталоги 1.4b.

Следствие: отдельный случайный пароль нужен только для Net2FTP-соединения с SFTP конкретного проекта. Он не меняет вход по SSH-ключу и не выдаётся в браузер. Для первого изолированного варианта password authentication включается только в проектном SFTP-контейнере: Net2FTP использует locked SFTP-only аккаунт проекта, chroot которого остаётся `/srv`, без shell/TTY/forwarding. Случайный пароль хранится в secret volume Net2FTP и в защищённом состоянии SFTP-контейнера; он заменяется при пересоздании интеграции. Запрещено писать его в PostgreSQL, API-ответы, журналы или Caddyfile. SFTP-контейнер присоединяется к выделенной внутренней сети только с Net2FTP данного проекта; host port остаётся привязан к loopback.

## Архитектура

1. **Backend control plane** проверяет текущую платформенную сессию, активность учётной записи, доступ к проекту и разрешение `sftp`. Он создаёт/запускает Net2FTP только для этого проекта и возвращает same-origin URL. Клиент не передаёт произвольный hostname, порт, container ID или credentials.
2. **Отдельный Net2FTP container на проект** запускается лениво и останавливается по существующему lifecycle проекта. Он работает без привилегий, с read-only root filesystem, удалёнными capabilities, ограничениями RAM/CPU/PIDs, ротацией логов и собственным малым tmpfs. Контейнер не монтирует каталог проекта и не имеет Docker socket.
3. **Project-scoped internal network** соединяет Net2FTP данного проекта с его SFTP-контейнером и приватным интерфейсом небольшого gateway. Сеть не подключается к контейнеру сайта, MariaDB, другим проектам или egress-сети. Отдельная internal ingress network соединяет только Caddy и gateway этого проекта. Gateway слушает только на ingress-интерфейсе; на project-scoped интерфейсе listener отсутствует. Net2FTP не присоединён к ingress network и не может достичь Caddy, backend или другого проекта. Caddy проксирует к gateway по отдельной ingress network и не присоединяется к project-scoped сети. Новый host port не публикуется; существующее loopback-поведение SFTP сохраняется.
4. **SFTP auth для Net2FTP** использует отдельного ограниченного пользователя/credential, chroot которого совпадает с корнем файлов проекта. Пароль создаётся только внутри control plane и доставляется через временный секретный mount. Текущий пользователь `project` и его ключевой доступ остаются отдельным и неизменённым.
5. **Same-origin authenticated proxy** передаёт HTTP-запросы Net2FTP только после backend-проверки владельца или участника с `sftp`. Caddy выполняет `forward_auth` к backend для каждого запроса. Upstream получает только отдельную Net2FTP session cookie; cookie платформы `__Host-zh`, `Authorization`, `Origin` и клиентские forwarded headers удаляются или пересоздаются доверенным proxy. Proxy не доверяет project ID из URL без повторной серверной авторизации, ограничивает методы/размер тела, не раскрывает внутреннее имя контейнера и не проксирует WebSocket/произвольные destinations.
6. **Browser isolation**: Net2FTP открывается только внутри iframe с `sandbox="allow-scripts allow-forms allow-downloads"`; атрибуты `allow-same-origin`, `allow-top-navigation` и `allow-popups` отсутствуют. Поэтому JS Net2FTP не может читать DOM панели или обращаться к её API как same-origin. CSP ограничивает scripts/styles/connect/forms ресурсами приложения, запрещает plugins и framing с чужих origin и не включает `unsafe-eval`/`unsafe-inline` для scripts. Для Net2FTP route Caddy заменяет глобальные `X-Frame-Options: DENY` и `frame-ancestors 'none'` на frame policy, разрешающую только `'self'`, и добавляет CSP `sandbox` без `allow-same-origin`. Встроенный экран не имеет ссылки «открыть в новой вкладке».
7. **Cookie separation**: Caddy передаёт в upstream только cookie `ZHNet2Ftp`, с ограниченным path `/_net2ftp/<project-id>/`, `HttpOnly`, `Secure`, `SameSite=Strict`. Browser может приложить `__Host-zh` к запросу панели; его использует только backend `forward_auth`, upstream Net2FTP этот cookie никогда не получает.
   Panel API responses из sandboxed frame должны оставаться нечитаемыми cross-origin; мутирующие API-запросы с opaque-origin `Origin: null` остаются запрещены существующей origin/CSRF-проверкой backend.
8. **Sandbox compatibility gate**: перед выпуском подтвердить, что Net2FTP 1.4b работает внутри sandbox без `allow-same-origin` и без ослабления CSP. Если нужный поток требует снять sandbox/CSP, выпуск останавливается.

## Пользовательский поток

- В существующем разделе SFTP проекта появляется действие `Otwórz Net2FTP`.
- Пользователь нажимает кнопку; backend применяет ту же project permission `sftp`, проверяет, что проект поддерживает изолированный SFTP, и запускает интеграцию при необходимости.
- UI показывает встроенный sandboxed iframe по пути `/_net2ftp/<project-id>/`. Net2FTP не открывается отдельной вкладкой, не показывает поля выбора сервера/порта и работает только с файлами проекта.
- Остановка или удаление проекта останавливает и удаляет его Net2FTP runtime и внутреннюю сеть. Повторное включение создаёт новый credential.
- Для лёгких проектов без контейнера действие недоступно до появления отдельной SFTP реализации для этого execution mode.

## Ошибки и восстановление

- Отсутствующие SFTP, неподдерживаемый runtime, недоступность Docker или невозможность создать изолированную сеть дают понятное сообщение в польском интерфейсе; приложение не возвращается к публичному/произвольному FTP.
- Ошибка запуска удаляет только созданные ресурсы Net2FTP текущего проекта и не затрагивает сайт/SFTP других проектов.
- Ошибка upstream во время сессии возвращает ограниченный 502/503 без внутренних адресов и секретов.
- Если iframe sandbox, отдельная session cookie или CSP ломают требуемый Net2FTP flow, показать ошибку и отключить действие; ослаблять browser isolation нельзя.
- Все create/start/stop/delete действия проверяют доступ и записывают audit action без credentials.
- Лимит запуска Net2FTP — не более одного активного экземпляра на проект; сервис не запускается автоматически при старте всей платформы.

## Тесты и критерии приёмки

### Unit/API

- Только владелец/админ или участник с `sftp` может создать сессию; другие пользователи получают 404/403 согласно существующей модели.
- После отзыва разрешения доступ к proxy прекращается на следующем запросе.
- Нельзя подменить project ID, host, port, credential path или Net2FTP upstream.
- Повторный запуск идемпотентен; второй контейнер для проекта не создаётся.
- Отсутствие SFTP/неподдерживаемый execution mode не создаёт частичных runtime.
- Ошибка Docker и ошибка upstream не раскрывают secret/config/container ID.
- Остановка/удаление проекта очищает только связанные ресурсы.

### Изоляция в disposable Compose окружении

- Net2FTP может достичь только SFTP того же project ID по внутреннему имени и порту.
- Net2FTP не достигает SFTP другого проекта, контейнера сайта, MariaDB, PostgreSQL, host services, gateway listener, Caddy или произвольных internet destinations.
- В iframe нельзя читать `window.parent.document`, навигировать верхнее окно или открыть popup; вызов panel API не получает читаемый ответ, а мутирующие запросы с `Origin: null` отклоняются backend origin/CSRF проверкой.
- HTTP capture подтверждает, что `__Host-zh`, `Authorization` и клиентские forwarded/project headers не попадают в Net2FTP upstream.
- Net2FTP/gateway не имеют published ports; существующий SFTP loopback mapping сохраняется. Нет Docker socket, project bind mount, `--privileged` или host namespace.
- SFTP account Net2FTP ограничен тем же chroot и не может получить shell, port forwarding или выйти из каталога проекта.
- Сканирование запроса Net2FTP с localhost metadata/internal host и произвольным внешним hostname отклоняется.
- Upload/edit/download/rename/delete работают только внутри текущего проекта.
- Архивы/пути с `../`, абсолютными путями, symlink и специальными файлами отклоняются либо обработка архивов остаётся выключенной.
- Проверить лимиты памяти, PID, CPU и ротацию журналов контейнера.

### Существующая функциональность

Перед включением выполнить frontend/backend typecheck, существующие unit/security/frontend tests и Compose config validation. В тестовом окружении проверить текущий SFTP по ключу, terminal, файловый менеджер и project lifecycle без изменений результата. Не запускать нагрузочные тесты или интеграцию на production для приёмки.

## Этапы поставки

1. Зафиксировать архив Net2FTP в проекте по checksum и выполнить обзор его PHP-кода, зависимостей, ZIP/TAR extraction и конфигурации. Если текущий релиз нельзя безопасно зафиксировать/патчить, остановиться и сообщить блокер.
2. Реализовать runtime builder и unit-тесты в disposable окружении; без production deployment.
3. Реализовать session proxy и API authorization с тестами чужого проекта и отзыва прав.
4. Добавить кнопку/состояния и sandboxed iframe в существующий UI SFTP согласно skill `zawertun-professional-ui`; проверить loading/error/mobile/focus состояния и frontend build.
5. Провести изоляционные integration-тесты и независимый security review.
6. Подготовить безопасное развёртывание отдельно. Production изменять только после отдельной проверки backup/rollback и успешного тестового окружения.

## Не входит в этот проект

- Замена текущего file manager или SFTP-клиента.
- Изменение существующей аутентификации SFTP по SSH-ключам.
- Включение обычного FTP/FTPS, доступ к произвольным серверам, общая Net2FTP-служба с доступом ко всем проектам.
- Изменение DNS, Cloudflare Tunnel, Caddy routes пользовательских сайтов, firewall, SSH или сетевых настроек хоста.
- Email verification, внешний help-сайт, PHP без Docker или проектные БД без Docker; эти функции требуют отдельных спецификаций и циклов проверки.
