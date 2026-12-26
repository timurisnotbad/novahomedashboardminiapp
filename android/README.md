# Nova CRM для Android

Самостоятельное приложение: CRM в своём окне (системный компонент Android WebView), Chrome и сервисы Google не нужны.
Страницы приходят с сервера, поэтому новые версии CRM видны без нового APK. Новый APK нужен, только если меняется
само приложение: код в `app/`, иконка, название, адрес.

- `MainActivity` — окно, вход, камера и файлы, скачивание и отправка PDF/Excel, звонки и ссылки наружу, «Нет связи».
- `NewsService` — уведомления: одно тихое соединение с `GET /api/crm/app/news` (сервер отвечает, когда гость ждёт).
  Android держит такую службу только с постоянной беззвучной строкой в шторке.
- `WakeReceiver` — запуск после включения телефона и проверка связи раз в 15 минут.

Сборка: JDK 17+, Android SDK 36, Gradle 8.14.

    export ANDROID_HOME=… NOVA_KEYSTORE=/путь/nova-crm.jks NOVA_KEYSTORE_PASSWORD=…
    gradle :app:assembleRelease      # app/build/outputs/apk/release/app-release.apk
    gradle :app:assembleDebug        # для проверки: CRM на http://localhost:8000, adb reverse tcp:8000 tcp:8000

- Ключ подписи хранит владелец, в репозитории его нет. Другим ключом установленное приложение не обновить.
- Для каждого нового APK увеличьте `versionCode`.
- `frontend/.well-known/assetlinks.json` нужен, чтобы ссылки на CRM из Telegram открывались сразу в приложении.
- Google Play: нужен AAB (`gradle :app:bundleRelease`) и пояснения к двум разрешениям: служба `specialUse` и работа без
  экономии батареи.
