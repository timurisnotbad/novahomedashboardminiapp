# Nova CRM для Android

Приложение открывает https://app.novahomedashboard.com/crm/ на весь экран через браузер телефона (Trusted Web Activity).
Новые версии CRM приходят сами, новый APK нужен только при смене иконки, названия или адреса.

Сборка: JDK 17+, Android SDK 36, Gradle 8.14.

    export ANDROID_HOME=… NOVA_KEYSTORE=/путь/nova-crm.jks NOVA_KEYSTORE_PASSWORD=…
    gradle :app:assembleRelease      # app/build/outputs/apk/release/app-release.apk

- Ключ подписи хранит владелец, в репозитории его нет. Другим ключом установленное приложение не обновить.
- Отпечаток ключа лежит в `frontend/.well-known/assetlinks.json`. Не совпал отпечаток — сверху видна адресная строка.
- Для каждого нового APK увеличьте `versionCode`.
- Для Google Play нужен AAB (`gradle :app:bundleRelease`), и в assetlinks.json добавляется второй отпечаток, который покажет Play Console.
