/**
 * Public, server-rendered informational pages. No user identifiers, private URLs,
 * dynamic pricing or universal service guarantees in crawler-visible HTML.
 */
import {SEO_DIAGNOSTICS} from './seo-diagnostics.ts';

export type SeoSection={heading:string;paragraphs:string[];points?:string[]};
export type SeoFaq={question:string;answer:string};
export type SeoPage={
  path:string;label:string;title:string;description:string;headline:string;
  lead:string;sections:SeoSection[];faq:SeoFaq[];
};
export const SEO_PAGES:ReadonlyArray<SeoPage>=[
  {
    path:'/vpn',label:'VPN',title:'VPN для Android и iPhone — подключение и отличия от DNS | MNEBYVPN',
    description:'Как работает VPN, когда он нужен вместо Smart DNS, что проверить при ошибке подключения. Инструкция и варианты доступа MNEBYVPN.',
    headline:'VPN для Android и iPhone: когда нужен полный туннель',
    lead:'VPN создаёт защищённый туннель от устройства до VPN-сервера. Он полезен там, где обычного DNS недостаточно: для приложений, соединений по IP и сетей с ограничениями. MNEBYVPN предлагает VPN как отдельный режим и как часть экосистемы.',
    sections:[
      {heading:'Чем VPN отличается от Smart DNS',paragraphs:[
        'VPN передаёт выбранный клиентом трафик через туннель. Smart DNS обрабатывает доменные запросы и в MNEBYVPN может работать вместе с отдельными серверными маршрутами. Эти технологии решают разные задачи.',
        'Если приложение не подключается по причине сетевой фильтрации, один лишь другой DNS-адрес не всегда поможет. Поэтому в MNEBYVPN доступны оба режима — можно подобрать подходящий для конкретной сети.'
      ]},
      {heading:'Как подключить VPN',paragraphs:[
        'Выберите VPN-тариф или пакет «3 в 1», получите персональную подписку в личном кабинете и добавьте её в совместимый VPN-клиент на устройстве. Подсказки по импорту отображаются при выдаче доступа.',
        'Не передавайте персональную ссылку третьим лицам. После подключения проверьте работу нужного приложения и при необходимости обратитесь в поддержку.'
      ],points:['Android: откройте совместимый клиент и импортируйте персональную подписку.','iPhone: используйте поддерживаемый VPN-клиент и следуйте инструкции в личном кабинете.','Если VPN не соединяется, проверьте сеть, актуальность срока доступа и время устройства.']},
      {heading:'Что делать, если VPN не работает',paragraphs:[
        'Сначала проверьте обычное соединение без VPN, затем попробуйте другую сеть — например, домашний Wi-Fi вместо мобильного интернета. Результат может различаться у операторов и в конкретных регионах.',
        'Не обещаем работу на любой сети и не называем VPN абсолютной анонимностью: соединение и политика приложения требуют отдельных проверок.'
      ]}
    ],
    faq:[
      {question:'Нужно ли выключать Smart DNS при использовании VPN?',answer:'Нет обязательного требования отключать его заранее. Совместимость зависит от ОС, настроек VPN-клиента и DNS-маршрутов; проверяйте конкретную комбинацию.'},
      {question:'VPN и прокси Telegram — одно и то же?',answer:'Нет. Прокси Telegram предназначен для Telegram, а VPN может маршрутизировать трафик других приложений согласно настройкам клиента.'}
    ]
  },
  {
    path:'/smart-dns',label:'Smart DNS',title:'Smart DNS без VPN — подключение на Android, iPhone и Mac | MNEBYVPN',
    description:'Персональный Smart DNS MNEBYVPN: частный DNS (DoT) для Android, профиль .mobileconfig для iPhone и Mac. Сравнение с VPN, цены и диагностика подключения.',
    headline:'Smart DNS без постоянно включённого VPN',
    lead:'Один раз настройте персональный DNS на устройстве вместо постоянного включения VPN для поддерживаемых сервисов. MNEBYVPN выдаёт личное имя хоста DoT для Android и профиль для Apple. Если нужное соединение требует полноценного туннеля, выберите VPN или пакет «3 в 1».',
    sections:[
      {heading:'Чем Smart DNS отличается от обычного DNS и VPN',paragraphs:[
        'Обычный DNS отвечает на вопрос, по какому сетевому адресу находится домен. Private DNS на Android дополнительно шифрует DNS-запросы через DNS-over-TLS (DoT). Это не означает, что весь интернет-трафик шифруется отдельным туннелем.',
        'Smart DNS MNEBYVPN сочетает персональное DNS-подключение со специальными маршрутами для поддерживаемых доменов. Остальной интернет не требуется перенаправлять через VPN. Сам по себе Smart DNS не является средством полной анонимности, не меняет внешний IP для всех сайтов и не устраняет ограничения аккаунта или самого сервиса.',
        'VPN включает туннель в совместимом клиенте и подходит, когда приложению нужен другой сетевой маршрут. Smart DNS и VPN можно сравнивать отдельно; при их совместном использовании выбирайте одну страну в обеих настройках.'
      ]},
      {heading:'Как получить личный Smart DNS MNEBYVPN',paragraphs:[
        'Откройте каталог, выберите «Smart Доступ» или «Экосистема 3 в 1» и войдите в личный кабинет. После создания доступа в карточке подписки появятся персональные настройки. Для Android нажмите «Копировать DoT», для iPhone или Mac — «Скачать профиль Apple (.mobileconfig)». Не используйте чужой адрес и не размещайте свой в публичных чатах.',
        'Если адрес ранее выпускался в другой сессии, кабинет может предложить перевыпустить его. Учитывайте предупреждение: прежний адрес отключится, поэтому обновите настройки на всех своих устройствах, где он ещё используется. Не перевыпускайте профиль без необходимости.'
      ]},
      {heading:'Android: настройка частного DNS по шагам',paragraphs:[
        'На Android 9 и новее откройте «Настройки» → «Сеть и интернет» → «Частный DNS». На Samsung Galaxy ищите «Подключения» → «Другие настройки подключения» → «Частный DNS» или «Персональный DNS-сервер». Название зависит от версии системы.',
        'Выберите режим с именем хоста поставщика и вставьте личный DoT-адрес целиком. Это именно имя хоста — без https://, порта, пробелов или ссылки VPN. Не пытайтесь вставить его в поле IP-адреса DNS1/DNS2.'
      ],points:['Сохраните настройку и убедитесь, что система не сообщает об ошибке DNS.','Проверьте обычный сайт, затем нужный поддерживаемый ресурс. Проверьте браузер и приложение отдельно.','При сбое переключитесь на другую сеть. Чтобы восстановить прежнее подключение, верните исходный режим частного DNS.']},
      {heading:'iPhone, iPad и Mac: установка DNS-профиля',paragraphs:[
        'Откройте свой кабинет в Safari и скачайте выданный профиль .mobileconfig. На iPhone или iPad перейдите в «Настройки» → «Профиль загружен» и подтвердите установку после проверки назначения. Установка только из собственного кабинета важна: профиль меняет системные настройки.',
        'На Mac откройте загруженный файл и перейдите в «Системные настройки» → «Основные» → «Управление устройством». Проверьте установку профиля. При необходимости можно удалить только профиль MNEBYVPN из управления устройством и вернуть предыдущие настройки. Не удаляйте профиль организации или другой действующий профиль без согласования.'
      ]},
      {heading:'Роутер и телевизор: не каждый поддерживает DoT',paragraphs:[
        'Если в настройках роутера или телевизора есть DNS-over-TLS и поле имени сервера, проверьте инструкцию производителя: это возможный способ подключения. Обычные поля IPv4 DNS1/DNS2 не подходят для персонального имени. Совместимость конкретной модели не гарантируется.',
        'Если устройство использует собственный DNS, сетевой маршрут может отличаться от системного. Проверяйте нужное приложение после изменения настроек; при необходимости сравните с VPN или обратитесь в поддержку.'
      ]},
      {heading:'Сравнение тарифов Smart DNS',paragraphs:[
        'Smart Доступ включает персональный DNS и Telegram-прокси; VPN в него не входит. Пакет «3 в 1» добавляет VPN до трёх устройств. Публичный каталог на 27 декабря 2026 года указывает лимит DNS 1 000 000 запросов за 30 дней для обоих вариантов. Это количество запросов, а не объём трафика.',
        'Если вашей учётной записи доступен пробный Smart DNS, сначала проверьте нужные приложения в своей сети. Для продолжительного тарифа уточняйте цены и условия в каталоге, особенно если используете несколько устройств.'
      ]}
    ],
    faq:[
      {question:'Нужно ли отдельное приложение для Smart DNS?',answer:'На поддерживаемом Android используется системный Private DNS, а на Apple — профиль. Отдельный VPN-клиент для этого не нужен.'},
      {question:'Чем персональный DNS отличается от бесплатного публичного DNS?',answer:'Обычный публичный DNS разрешает имена доменов. Личный адрес MNEBYVPN связан с подпиской и поддерживаемыми маршрутами. Объём и срок доступа проверяются в вашем кабинете.'},
      {question:'Что делать, если после настройки пропал интернет?',answer:'Верните предыдущую настройку DNS, проверьте обычный интернет и имя хоста. Затем попробуйте другую сеть или сообщите в поддержку модель устройства и ошибку без самого адреса.'},
      {question:'Работает ли Smart DNS в любой сети и для всех приложений?',answer:'Нет. Доступность зависит от сети, настроек устройства, поддерживаемых маршрутов и правил сервиса. Открытие страницы не гарантирует авторизацию и работу всех функций.'}
    ]
  },
  {
    path:'/chatgpt',label:'ChatGPT',title:'VPN и Smart DNS для ChatGPT — подключение, ошибки и проверка | MNEBYVPN',
    description:'Как проверить, почему ChatGPT не работает: сайт, вход, ответы, файлы и мобильное приложение. Когда нужен Smart DNS или VPN, тарифы MNEBYVPN и ограничения OpenAI.',
    headline:'VPN и Smart DNS для ChatGPT',
    lead:'Если ChatGPT не загружается из-за сетевой проблемы, сначала выясните, где происходит сбой: загрузка сайта, вход в аккаунт или ответы. Smart DNS MNEBYVPN и VPN — два разных варианта сетевого подключения. Они не меняют правила OpenAI: доступ из неподдерживаемых стран может привести к ограничениям аккаунта.',
    sections:[
      {heading:'Почему ChatGPT не открывается: проверка за несколько минут',paragraphs:[
        'Проверьте обычный интернет и официальный адрес chatgpt.com. Если другие сайты работают, посмотрите состояние ChatGPT на status.openai.com. Если есть подтверждённый сбой у OpenAI, не покупайте VPN ради его устранения.',
        'Попробуйте тот же сценарий на другой разрешённой сети или в приватном окне браузера. Ошибка загрузки адреса, зависание страницы, отказ входа и обрыв ответа требуют разных действий. Для проверки используйте свой аккаунт и исходный способ входа.'
      ],points:['Страница не загружается: проверьте сеть и системные настройки DNS.','Не получается войти: проверьте способ авторизации, действующие требования OpenAI к региону и аккаунту.','Чат зависает после начала ответа: проверьте статус сервиса и сравните другую сеть. Некоторые функции используют длительные соединения WebSocket.']},
      {heading:'Выбор подключения: Smart DNS или VPN',paragraphs:[
        'Smart DNS может использоваться для поддерживаемых сетевых сценариев без постоянного VPN. Для Android выдаётся личный DoT-адрес, для iPhone и Mac — профиль Apple. Если соединение требует туннеля, можно отдельно подключить VPN.',
        'Перед покупкой длительного тарифа проверьте нужную функцию на своём устройстве. Включайте по одному режиму, чтобы понять, что изменилось. Если ошибка возникла только при включённом VPN или DNS, верните первоначальную настройку и сравните результат. OpenAI рекомендует при сетевых ошибках проверять работу также без прокси, VPN и защищённых DNS-инструментов.'
      ]},
      {heading:'ChatGPT на телефоне: Android и iPhone',paragraphs:[
        'Получите настройки Smart DNS в собственном кабинете MNEBYVPN: «Копировать DoT» для системного частного DNS Android либо «Скачать профиль Apple (.mobileconfig)» для iPhone. Подробные инструкции приведены в отдельной странице Smart DNS.',
        'Сначала проверьте ChatGPT в браузере после подключения, затем отдельно официальное мобильное приложение, если оно доступно на вашем устройстве и в вашем регионе. Приложение может реагировать на сетевые ограничения, время устройства, обновления и авторизацию иначе, чем браузер.',
        'Если браузер работает, а приложение нет, сравните Wi-Fi и мобильный интернет, обновите приложение через официальный магазин и сверяйтесь с инструкцией OpenAI. При повторном входе используйте тот же способ авторизации.'
      ]},
      {heading:'Проверьте именно те функции, которые вам нужны',paragraphs:[
        'Войдите в аккаунт и отправьте короткий нейтральный вопрос в новом чате. Дождитесь полного ответа. Если пользуетесь загрузкой файлов или голосовым режимом, проверьте их отдельно доступным для вас способом: успешный текстовый ответ не доказывает, что будут работать файлы, голос и все остальные функции.',
        'Если загрузка файла не проходит, используйте небольшой тестовый файл без личной информации. Для проблем с голосом проверьте разрешение на микрофон и поддержку функции в аккаунте. Не отправляйте в поддержку содержимое приватных диалогов, токены и персональные VPN/DNS-настройки.'
      ]},
      {heading:'Когда смена DNS или VPN не поможет',paragraphs:[
        'Ошибка о неподдерживаемой стране означает ограничения доступности OpenAI, а не просто поломку DNS. Сверьте официальный список поддерживаемых стран и территорий. Не используйте сетевые настройки для обхода ограничений аккаунта или правил сервиса.',
        'Также DNS и VPN не увеличивают лимиты запросов и не заменяют подписку ChatGPT. Если исчерпан лимит, возникла ошибка оплаты или недоступна функция тарифа, решайте это через настройки аккаунта и официальную поддержку OpenAI.'
      ]}
    ],
    faq:[
      {question:'Какой VPN выбрать для ChatGPT при сетевой ошибке?',answer:'VPN Лайт рассчитан на одно устройство, пакет «3 в 1» включает VPN, Smart DNS и Telegram-прокси. Если доступен обычный интернет или достаточно Smart DNS, постоянный туннель может быть не нужен. Сначала проверьте причину проблемы.'},
      {question:'Почему ChatGPT работает через браузер, но не в приложении?',answer:'Веб и приложение могут использовать разные операции авторизации и сети. Проверьте версию приложения, время устройства и тот же аккаунт на другой разрешённой сети.'},
      {question:'Поможет ли DNS, если OpenAI пишет о недоступности страны?',answer:'Сетевой режим не меняет условия использования OpenAI и не снимает ограничения аккаунта. Проверьте официальный список поддерживаемых стран.'},
      {question:'Где узнать, есть ли сбой ChatGPT сейчас?',answer:'На официальном сайте статуса OpenAI. Если сбой подтверждён, дождитесь восстановления сервиса, прежде чем менять сеть.'}
    ]
  },
  {
    path:'/claude',label:'Claude и Claude Code',title:'Claude AI и Claude Code не открываются — доступ и диагностика | MNEBYVPN',
    description:'Как проверить доступ к Claude и Claude Code: сеть, DNS, авторизация и различия веб-версии и CLI. Smart DNS и VPN от MNEBYVPN.',
    headline:'Claude AI и Claude Code: что делать при ошибке доступа',
    lead:'Claude работает в браузере, а Claude Code использует собственные сетевые обращения в среде разработки. Если один вариант открывается, а другой нет, причину нужно искать отдельно: требования к аккаунту и сети могут различаться.',
    sections:[
      {heading:'Проверка Claude в браузере',paragraphs:[
        'Сначала откройте официальный сайт claude.ai. Разделите проблемы: недоступен сам адрес, не проходит вход или чат открывается, но запросы не отправляются. Так легче понять, что именно нужно исправить.',
        'Если сайт не отвечает, проверьте подключение в другой сети и актуальные сообщения Anthropic о состоянии сервисов.'
      ]},
      {heading:'Особенности Claude Code',paragraphs:[
        'Терминальный инструмент может выполнять API-запросы и обращаться к дополнительным ресурсам, не совпадающим с теми, которые видит браузер. Поэтому успех обычного входа на claude.ai ещё не доказывает работоспособность CLI.',
        'Проверьте выход в интернет из самой среды выполнения, настройки прокси при их использовании и ошибки авторизации. Не размещайте API-ключи, рабочие токены или логи с секретами в открытых обращениях.'
      ]},
      {heading:'Как использовать MNEBYVPN',paragraphs:[
        'Подключите персональный Smart DNS и проверьте нужный сценарий Claude. Если сетевого маршрута недостаточно, попробуйте VPN и повторите проверку.',
        'Доступ к сетевым адресам не заменяет регистрацию в поддерживаемом регионе и не отменяет правила Anthropic.'
      ]}
    ],
    faq:[
      {question:'Почему Claude открывается в браузере, но Claude Code не работает?',answer:'Это разные клиенты с возможными различиями в адресах, среде выполнения и аутентификации. Проверьте сетевые запросы и авторизацию именно Claude Code.'},
      {question:'Скрывает ли Smart DNS мой API-ключ?',answer:'Нет. DNS не является хранилищем ключей и не заменяет безопасность аккаунта и переменных среды.'}
    ]
  },
  {
    path:'/gemini',label:'Google Gemini',title:'VPN и Smart DNS для Google Gemini — настройка и проверка | MNEBYVPN',
    description:'VPN для Google Gemini или Smart DNS? Как подключить MNEBYVPN на Android и iPhone, проверить доступ в браузере или приложении. Тарифы и диагностика ошибок.',
    headline:'VPN и Smart DNS для Google Gemini',
    lead:'Хотите пользоваться Gemini без постоянно включённого VPN? Начните с персонального Smart DNS MNEBYVPN. Если нужное соединение требует туннеля, выберите VPN. Ни один режим не меняет правила доступности Gemini, установленные Google: проверяйте работу именно на своём устройстве и аккаунте.',
    sections:[
      {heading:'Что выбрать для Gemini: Smart DNS или VPN?',paragraphs:[
        'Smart DNS направляет соединения с поддерживаемыми сервисами по специальным маршрутам, не перенаправляя весь интернет через VPN. Для Android выдаётся личное имя хоста DoT, для iPhone — профиль DNS. VPN использует отдельный клиент и туннель. Если сеть фильтрует соединения после DNS или приложение использует собственные сетевые настройки, Smart DNS может оказаться недостаточным.',
        'Не меняйте оба режима одновременно во время диагностики: иначе сложно понять, какой помог. Если используете их вместе, выбирайте одну страну в обеих настройках.'
      ],points:['Smart Доступ — Smart DNS и Telegram-прокси; VPN не входит.','VPN Лайт — VPN для одного устройства.','Экосистема «3 в 1» — Smart DNS, Telegram-прокси и VPN до трёх устройств.']},
      {heading:'Как подключить Gemini на Android',paragraphs:[
        'На mnebyvpn.site выберите «Smart Доступ» или «3 в 1», войдите в личный кабинет и после получения доступа откройте карточку подписки. Скопируйте личный адрес Private DNS (DoT) — не вставляйте вместо него ссылку на сайт или ссылку VPN.',
        'В настройках Android найдите «Частный DNS» (на некоторых телефонах — «Персональный DNS»), выберите имя хоста поставщика и вставьте скопированный адрес. Сохраните настройки. Если система пишет, что подключение к DNS невозможно, верните предыдущий режим и проверьте соединение или обратитесь в поддержку.'
      ],points:['Откройте gemini.google.com в браузере и войдите в свой аккаунт.','Если вход доступен, отправьте короткий запрос, например «Сколько минут в часе?», и дождитесь ответа.','Отдельно проверьте приложение Gemini, если оно установлено и доступно вашему аккаунту. Работа браузера не доказывает работу приложения.']},
      {heading:'Как подключить Gemini на iPhone и iPad',paragraphs:[
        'В личном кабинете MNEBYVPN на карточке активной подписки скачайте профиль Apple (.mobileconfig). Открывайте только профиль, полученный в своём кабинете. В настройках iOS найдите загруженный профиль, проверьте его назначение и подтвердите установку по инструкции Apple.',
        'Затем откройте Gemini в Safari, попробуйте войти и отправить короткий запрос. При проблемах проверьте, установлен ли профиль и не действует ли другой профиль DNS или VPN. Для удаления профиля используйте «Настройки» → «Основные» → «VPN и управление устройством». Не удаляйте рабочие или корпоративные профили без согласования.'
      ]},
      {heading:'Если Smart DNS не помог: проверка через VPN',paragraphs:[
        'Выберите VPN Лайт или пакет «3 в 1», откройте карточку VPN в личном кабинете и следуйте инструкции для вашего устройства. Импортируйте выданную персональную подписку в совместимый клиент. Проверьте подключение и повторите тот же короткий запрос в Gemini.',
        'Если браузер открывается, но вход или отправка запроса не работают даже через VPN, дальнейшая смена сетевых настроек может ничего не изменить. Проверьте официальные условия Google, состояние аккаунта и повторите тест в другой сети. Не отправляйте поддержке персональные ссылки, пароли и коды входа.'
      ]},
      {heading:'Gemini не работает, а Google AI Studio или Antigravity открываются?',paragraphs:[
        'Gemini, Google AI Studio и Google Antigravity имеют различные сетевые обращения и требования к аккаунту. Для каждого отдельно проверяйте загрузку страницы, авторизацию, выбор модели и выполнение запроса. Для Gemini мобильное приложение и веб-версия также имеют разные условия доступности.',
        'Не обещаем, что один способ подключения работает во всех странах, у любых операторов и для всех функций Google. Если нужен конкретный сценарий, прежде чем покупать длительную подписку, уточните у поддержки возможность проверки на вашем устройстве.'
      ]}
    ],
    faq:[
      {question:'Какой VPN выбрать для Google Gemini?',answer:'VPN Лайт подходит, если нужен VPN на одном устройстве. Если одновременно нужны Smart DNS, Telegram-прокси и VPN на нескольких устройствах, сравните пакет «3 в 1». Доступ зависит от сети, аккаунта и условий Google.'},
      {question:'Можно ли пользоваться Gemini без VPN?',answer:'В поддерживаемых условиях — да, в обычном соединении или с Smart DNS для поддерживаемых маршрутов. Если доступен только сайт, но не чат, сначала выясните причину ошибки.'},
      {question:'Что делать при сообщении о недоступности региона?',answer:'Проверьте официальную доступность веб-версии или мобильного приложения и условия аккаунта. VPN и DNS не изменяют регион регистрации аккаунта и не отменяют правила Google.'},
      {question:'Могу ли я проверить работу до покупки длительной подписки?',answer:'Откройте актуальные тарифы MNEBYVPN. Если для вашей учётной записи доступен пробный Smart DNS или VPN, воспользуйтесь им; иначе уточните возможность проверки у поддержки.'}
    ]
  },
  {
    path:'/google-antigravity',label:'Google Antigravity',title:'Google Antigravity не работает — доступ и диагностика | MNEBYVPN',
    description:'Что делать, если Google Antigravity не открывается, не авторизуется или теряет соединение с ИИ-агентом. Различия сети, DNS и VPN.',
    headline:'Google Antigravity не работает: диагностика соединения',
    lead:'Google Antigravity — платформа разработки с ИИ-агентами. Если программа не проходит вход, не загружает модели или не выполняет задачи, нужно проверять не только сайт, но и сетевую среду, в которой запущен инструмент.',
    sections:[
      {heading:'Что проверить в первую очередь',paragraphs:[
        'Проверьте обычный доступ к интернету, обновления приложения и вход в Google-аккаунт. Зафиксируйте точный момент ошибки: на экране авторизации, при выборе модели или уже во время работы агента.',
        'Если подключение работает в браузере, но Antigravity сообщает об ошибке, возможны дополнительные сетевые обращения самого приложения. Отдельно проверьте доступность Google AI Studio и других сервисов Google, но не считайте их работу доказательством исправности Antigravity.'
      ]},
      {heading:'Smart DNS и VPN для Antigravity',paragraphs:[
        'MNEBYVPN позволяет попробовать персональный Smart DNS и при необходимости использовать VPN. Выбор зависит от того, блокируется ли только определение адреса либо дальнейшее соединение.',
        'Проверяйте именно вход в Antigravity, загрузку моделей и выполнение тестового задания. Сеть, аккаунт и собственные ограничения Google могут давать похожие внешне ошибки.'
      ]},
      {heading:'Как сообщить об ошибке в поддержку',paragraphs:[
        'Опишите операционную систему, используемую сеть и этап, на котором происходит сбой. Достаточно текста ошибки и времени появления; секреты, файлы проекта и токены отправлять не нужно.',
        'Официальные сведения о платформе публикует Google. MNEBYVPN не связан с Google и не управляет доступностью её продуктов.'
      ]}
    ],
    faq:[
      {question:'Antigravity и Gemini — это одно и то же?',answer:'Нет. Gemini — семейство ИИ-продуктов и моделей Google, а Antigravity — отдельная платформа разработки с ИИ-агентами.'},
      {question:'Почему вход проходит, но агент не отвечает?',answer:'Авторизация и работа агента используют разные операции. Проверьте сеть, статус сервисов Google и сообщения приложения на этапе выполнения задачи.'}
    ]
  },
  {
    path:'/telegram-proxy',label:'Прокси Telegram',title:'Прокси для Telegram — настройка и отличие от VPN | MNEBYVPN',
    description:'Для чего нужен Telegram-прокси, как подключить персональную ссылку, чем прокси Telegram отличается от VPN и что проверить при ошибке соединения.',
    headline:'Прокси Telegram: связь без постоянного VPN',
    lead:'Прокси Telegram — отдельный режим соединения для Telegram. Он не заменяет VPN для остальных приложений. В экосистеме MNEBYVPN прокси дополняет Smart DNS и VPN.',
    sections:[
      {heading:'Зачем нужен прокси в Telegram',paragraphs:[
        'При проблемах с подключением Telegram может использовать настроенный прокси-сервер. Это соединение относится к самому Telegram и не означает перенаправление всего трафика смартфона.',
        'Если не загружаются сайты в браузере или другое приложение, проверьте Smart DNS либо VPN — настройки прокси Telegram на них не распространяются.'
      ]},
      {heading:'Как подключить персональный доступ',paragraphs:[
        'Получите ссылку прокси в личном кабинете или в боте MNEBYVPN, откройте её в Telegram и подтвердите добавление. Проверьте соединение в настройках приложения.',
        'Ссылка персональная; не публикуйте её в чатах и не передавайте посторонним. При смене устройства пользуйтесь актуальными инструкциями в своём аккаунте.'
      ]},
      {heading:'Если Telegram не подключается',paragraphs:[
        'Проверьте обычную мобильную сеть или Wi-Fi, срок доступа, актуальность Telegram и статус самого прокси. Если проблема повторяется, напишите в поддержку.',
        'VPN может быть резервным вариантом, если конкретная сеть мешает работе прокси. Возможность соединения всегда зависит от текущих условий сети.'
      ]}
    ],
    faq:[
      {question:'Прокси Telegram ускоряет весь интернет?',answer:'Нет. Прокси Telegram не является общесистемным VPN и обычно не изменяет маршруты других приложений.'},
      {question:'Нужен ли VPN для Telegram при работающем прокси?',answer:'Не обязательно. Если прокси Telegram подключается и сообщения проходят, отдельно включать VPN только ради Telegram может не потребоваться.'}
    ]
  }
] as const;

export const SEO_REFERENCES:Readonly<Record<string,ReadonlyArray<{title:string;url:string}>>>=Object.freeze({
  '/vpn':[
    {title:'INCY — официальные версии клиента',url:'https://github.com/INCY-DEV/incy-platforms/releases'},
    {title:'Karing для iPhone — App Store',url:'https://apps.apple.com/ru/app/karing/id6472431552'},
  ],
  '/smart-dns':[
    {title:'Google — настройка частного DNS Android',url:'https://support.google.com/android/answer/9654714?hl=ru'},
    {title:'Samsung — настройки подключения и Private DNS',url:'https://www.samsung.com/us/support/answer/ANS10002546/'},
    {title:'Apple — установка профиля на iPhone и iPad',url:'https://support.apple.com/ru-ru/102400'},
    {title:'Apple — установка профиля на Mac',url:'https://support.apple.com/guide/mac-help/configuration-profiles-standardize-settings-mh35561/mac'},
  ],
  '/chatgpt':[
    {title:'OpenAI — состояние ChatGPT',url:'https://status.openai.com/'},
    {title:'OpenAI — поддерживаемые страны и территории',url:'https://help.openai.com/en/articles/7947663-chatgpt-and-openai-api-supported-countries-and-territories'},
    {title:'OpenAI — устранение ошибок ChatGPT',url:'https://help.openai.com/en/articles/7996703-troubleshooting-chatgpt-error-messages'},
    {title:'OpenAI — сетевые рекомендации для веб и приложений',url:'https://help.openai.com/en/articles/9247338-network-recommendations-for-chatgpt-errors-on-web-and-apps'},
    {title:'OpenAI — диагностика мобильного приложения',url:'https://help.openai.com/en/articles/7910461-troubleshooting-the-chatgpt-mobile-app'},
  ],
  '/claude':[
    {title:'Anthropic — состояние Claude',url:'https://status.claude.com/'},
    {title:'Claude Code — официальная инструкция',url:'https://code.claude.com/docs/en/quickstart'},
  ],
  '/gemini':[
    {title:'Google — официальный сайт Gemini',url:'https://gemini.google.com/'},
    {title:'Google — доступность веб-версии Gemini по странам',url:'https://support.google.com/gemini/answer/13575153?hl=ru'},
    {title:'Google — доступность мобильного приложения Gemini',url:'https://support.google.com/gemini/answer/14579026?hl=ru'},
    {title:'Google — настройка частного DNS на Android',url:'https://support.google.com/android/answer/9654714?hl=ru'},
    {title:'Apple — установка профиля конфигурации',url:'https://support.apple.com/ru-ru/102400'},
  ],
  '/google-antigravity':[
    {title:'Google Antigravity — официальная инструкция',url:'https://antigravity.google/docs/getting-started'},
  ],
  '/telegram-proxy':[
    {title:'Telegram — документация MTProto Proxy',url:'https://core.telegram.org/proxy'},
    {title:'Telegram — формат ссылок на прокси',url:'https://core.telegram.org/api/links'},
  ],
});

const ORIGIN='https://mnebyvpn.site';
// Public catalog observed 2026-12-27. The catalog at /#plans is authoritative;
// do not promise an unchanged future price or trial eligibility.
function geminiQuickStart():string {
  return '<section class="seo-gemini-start" aria-labelledby="gemini-start-title">'+
    '<h2 id="gemini-start-title">Подключение в трёх шагах</h2>'+
    '<ol class="seo-gemini-steps">'+
    '<li><strong>Выберите режим</strong><span>Smart DNS или VPN в каталоге MNEBYVPN</span></li>'+
    '<li><strong>Получите настройки</strong><span>Личный адрес DNS, профиль Apple или подписка VPN в кабинете</span></li>'+
    '<li><strong>Проверьте Gemini</strong><span>Откройте сайт, войдите и отправьте короткий запрос</span></li>'+
    '</ol><div class="seo-gemini-prices"><h3>Стоимость доступа на 15 дней</h3>'+
    '<ul><li><strong>89 ₽</strong> VPN Лайт</li><li><strong>149 ₽</strong> Smart Доступ</li>'+
    '<li><strong>249 ₽</strong> Экосистема «3 в 1»</li></ul>'+
    '<p>Цены указаны по публичному каталогу 27 декабря 2026 г. Актуальные условия и доступность пробного периода проверяйте в каталоге.</p></div>'+
    '<a class="button button-primary" href="/#plans">Выбрать VPN или Smart DNS</a> '+
    '<a class="seo-support-link" href="/#contact-support">Уточнить свой сценарий</a></section>';
}

// Design follows the Gemini guide, but each page offers a different useful
// next step. These are instructions, not simulated screenshots or E2E claims.
function connectionQuickStart(path:string):string {
  if(path==='/smart-dns')return '<section class="seo-connect-start" aria-labelledby="connect-start-title">'+
    '<h2 id="connect-start-title">Что вы получите в личном кабинете</h2>'+
    '<div class="seo-connect-grid"><article><h3>Android · Private DNS</h3>'+
    '<p>Кнопка «Копировать DoT» и персональное имя хоста для системных настроек.</p>'+
    '<p>Путь: настройки сети → Частный DNS → имя поставщика DNS.</p></article>'+
    '<article><h3>Apple · профиль DNS</h3><p>Кнопка «Скачать профиль Apple (.mobileconfig)».</p>'+
    '<p>Скачайте свой профиль и установите через настройки устройства.</p></article></div>'+
    '<h3>Smart DNS на 15 / 30 дней</h3><ul class="seo-connect-prices">'+
    '<li><strong>149 / 249 ₽</strong> Smart Доступ</li><li><strong>249 / 399 ₽</strong> Экосистема «3 в 1»</li></ul>'+
    '<p class="seo-snapshot">Цены проверены по публичному каталогу 27 декабря 2026 г. Актуальные условия и доступность пробного периода смотрите в каталоге.</p>'+
    '<a class="button button-primary" href="/#plans">Выбрать Smart DNS</a></section>';
  if(path==='/chatgpt')return '<section class="seo-connect-start" aria-labelledby="connect-start-title">'+
    '<h2 id="connect-start-title">С чего начать</h2>'+
    '<ol class="seo-connect-grid"><li><strong>Проверить сервис и аккаунт</strong><p>Проверьте <a href="https://status.openai.com/" rel="noopener noreferrer">статус ChatGPT</a> и условия доступа OpenAI.</p></li>'+
    '<li><strong>Сравнить сетевые режимы</strong><p>Если проблема именно в сети, сравните обычную сеть, Smart DNS и VPN по отдельности.</p></li></ol>'+
    '<h3>Стоимость сетевого доступа на 15 дней</h3><ul class="seo-connect-prices">'+
    '<li><strong>89 ₽</strong> VPN Лайт</li><li><strong>149 ₽</strong> Smart Доступ</li><li><strong>249 ₽</strong> Экосистема «3 в 1»</li></ul>'+
    '<p class="seo-snapshot">Цены проверены по публичному каталогу 27 декабря 2026 г. Это тарифы MNEBYVPN, а не подписка ChatGPT. Проверяйте актуальные условия в каталоге.</p>'+
    '<a class="button button-primary" href="/#plans">Сравнить тарифы VPN и Smart DNS</a> '+
    '<a class="seo-support-link" href="/smart-dns">Настройка Smart DNS на устройстве</a></section>';
  return '';
}
function esc(s:string):string {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
function ldJson(value:unknown):string {
  return JSON.stringify(value).replace(/</g,'\\u003c');
}
export function renderSeoPage(path:string):string|null {
  const page=SEO_PAGES.find(item=>item.path===path);
  if(!page)return null;
  const url=ORIGIN+page.path;
  const topicAnchors:Readonly<Record<string,Readonly<Record<string,string>>>>={
    '/smart-dns':{'/chatgpt':'VPN и Smart DNS для ChatGPT','/gemini':'Подключение Google Gemini','/vpn':'Когда выбрать VPN'},
    '/chatgpt':{'/smart-dns':'Настройка Smart DNS на Android и iPhone','/vpn':'Подключение VPN'},
  };
  const links=SEO_PAGES.filter(item=>item.path!==page.path)
    .map(item=>'<a class="seo-chip" href="'+item.path+'">'+esc(topicAnchors[path]?.[item.path]??item.label)+'</a>').join('');
  const sections=page.sections.map(s=>'<section class="seo-section"><h2>'+esc(s.heading)+'</h2>'+
    s.paragraphs.map(p=>'<p>'+esc(p)+'</p>').join('')+
    (s.points?'<ul>'+s.points.map(p=>'<li>'+esc(p)+'</li>').join('')+'</ul>':'')+
    '</section>').join('');
  const faq=page.faq.map(item=>'<details class="seo-answer"><summary>'+esc(item.question)+
    '</summary><p>'+esc(item.answer)+'</p></details>').join('');
  const officialLinks=(SEO_REFERENCES[path]??[]).map(source=>
    '<li><a href="'+esc(source.url)+'" rel="noopener noreferrer">'+esc(source.title)+'</a></li>'
  ).join('');
  const diagnostics=(SEO_DIAGNOSTICS[path]??[]).map((item)=>
    '<article class="seo-diagnostic-card"><h3>'+esc(item.symptom)+'</h3>'+
    '<p><strong>Что это может означать.</strong> '+esc(item.meaning)+'</p>'+
    '<p><strong>Что проверить дальше.</strong> '+esc(item.next)+'</p></article>'
  ).join('');
  const schema={
    '@context':'https://schema.org',
    '@graph':[
      {'@type':'WebPage','@id':url+'#webpage','url':url,'name':page.title,
        'description':page.description,'inLanguage':'ru-RU',
        'isPartOf':{'@id':ORIGIN+'/#website'}},
      {'@type':'BreadcrumbList','itemListElement':[
        {'@type':'ListItem','position':1,'name':'Главная','item':ORIGIN+'/'},
        {'@type':'ListItem','position':2,'name':page.label,'item':url}
      ]}
    ]
  };
  return '<!doctype html><html lang="ru"><head><meta charset="utf-8">'+
    '<meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<meta name="theme-color" content="#080c20">'+
    '<title>'+esc(page.title)+'</title>'+
    '<meta name="description" content="'+esc(page.description)+'">'+
    '<link rel="canonical" href="'+url+'">'+
    '<meta property="og:type" content="article">'+
    '<meta property="og:locale" content="ru_RU">'+
    '<meta property="og:site_name" content="MNEBYVPN">'+
    '<meta property="og:title" content="'+esc(page.title)+'">'+
    '<meta property="og:description" content="'+esc(page.description)+'">'+
    '<meta property="og:url" content="'+url+'">'+
    '<meta property="og:image" content="'+ORIGIN+'/brand-avatar.webp">'+
    '<meta name="twitter:card" content="summary">'+
    '<link rel="icon" type="image/webp" href="/brand-avatar.webp">'+
    '<link rel="stylesheet" href="/site.css">'+
    '<link rel="stylesheet" href="/seo-pages.css">'+
    '<script type="application/ld+json">'+ldJson(schema)+'</script></head><body>'+
    '<header class="header"><div class="shell seo-header"><a class="brand" href="/">'+
    '<img class="brand-avatar" alt="" src="/brand-avatar.webp" width="34" height="34">'+
    '<span class="brand-text">MNEBY<span>VPN</span></span></a>'+
    '<nav aria-label="Навигация"><a href="/">Главная</a><a href="/#plans">Тарифы</a>'+
    '<a href="/#contact-support">Поддержка</a></nav></div></header>'+
    '<main class="shell seo-page"><nav class="seo-crumbs" aria-label="Хлебные крошки">'+
    '<a href="/">Главная</a><span aria-hidden="true">/</span><span>'+esc(page.label)+'</span></nav>'+
    '<div class="seo-top"><p class="seo-kicker">MNEBYVPN · ПОМОЩЬ С ПОДКЛЮЧЕНИЕМ</p>'+
    '<h1>'+esc(page.headline)+'</h1><p class="seo-lead">'+esc(page.lead)+'</p>'+
    '<a class="button button-primary" href="/#plans">'+(path==='/gemini'?'Выбрать VPN или Smart DNS':path==='/smart-dns'?'Выбрать Smart DNS':path==='/chatgpt'?'Сравнить тарифы VPN и Smart DNS':'Посмотреть варианты доступа')+'</a></div>'+
    (path==='/gemini'?geminiQuickStart():connectionQuickStart(path))+
    '<section class="seo-diagnostics" aria-label="Разбор частых симптомов">'+
    '<h2>Не работает? Определите причину по признакам</h2>'+
    '<p class="seo-diagnostic-intro">Похожие ошибки могут возникать на разных этапах: в сети, в приложении или в аккаунте. Эти проверки помогут понять, куда смотреть дальше, но не заменяют диагностику сервиса.</p>'+
    '<div class="seo-diagnostic-grid">'+diagnostics+'</div></section>'+
    '<article class="seo-article">'+sections+'</article>'+
    '<section class="seo-faq" aria-label="Вопросы и ответы"><h2>Частые вопросы</h2>'+faq+'</section>'+
    '<section class="seo-sources" aria-label="Официальные источники"><h2>Официальные источники</h2>'+
    '<p>Документация и страницы владельцев сервисов для самостоятельной проверки условий доступа и настройки.</p>'+
    '<ul>'+officialLinks+'</ul></section>'+
    '<aside class="seo-next"><h2>Другие инструкции</h2><div class="seo-chips">'+links+'</div>'+
    '<p>Выберите режим подключения, который подходит вашей сети. Доступность отдельных ресурсов зависит от сети, аккаунта и правил владельца сервиса.</p>'+
    '<a class="seo-support-link" href="/#contact-support">Задать вопрос поддержке</a></aside></main>'+
    '<footer class="seo-footer"><div class="shell"><span>MNEBYVPN · VPN, Smart DNS и Telegram-прокси</span>'+
    '<a href="/privacy">Обработка данных</a><a href="/terms">Оферта</a></div></footer>'+
    '</body></html>';
}
