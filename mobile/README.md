# Kanveraw Farms – Android app

The app's screens are the web app in [`../app`](../app); this folder wraps them for the Play Store with
[Capacitor 9](https://capacitorjs.com). The app talks to the same Supabase database as the admin panel.

## Needs

- Node 24+
- JDK 21 as `JAVA_HOME` when building (Capacitor 9 plugins compile for Java 21).
  On this PC: `D:\DevTools\jdk-21.0.13.1+2`, so in Git Bash run
  `export JAVA_HOME="D:/DevTools/jdk-21.0.13.1+2"` first.
- Android SDK with platform 37 (`ANDROID_HOME`), or Android Studio

## Build

```bash
cd mobile
npm install
npm run apk       # debug APK  -> android/app/build/outputs/apk/debug/app-debug.apk
npm run bundle    # Play Store -> android/app/build/outputs/bundle/release/app-release.aab
```

`npm run sync` copies `../app` and the shared files it uses into `www/`, then into the Android project.
Run it (or `apk` / `bundle`) after every change to the app.

To open in Android Studio: `npx cap open android`.

## Signing (release)

`android/keystore.properties` (never committed) points at the upload key:

```
storeFile=C:/Users/<you>/Documents/KanverawFarms-Android-Keys/upload-keystore.jks
storePassword=...
keyAlias=upload
keyPassword=...
```

Keep the keystore and its password backed up outside git. Google Play keeps the real app-signing key
(Play App Signing); if the upload key is lost, Google can reset it.

## New version

1. Raise `versionCode` (+1 every upload) and `versionName` in `android/app/build.gradle`,
   and `VERSION` in `../app/app.js`.
2. `npm run bundle`, then upload the `.aab` in Play Console.

## Play Console details

- App id: `com.kanverawfarms`
- Privacy policy: https://kanverawfarms.com/privacy
- Account deletion: in the app (Account → Delete my account) and https://kanverawfarms.com/delete-account
- Data safety: phone number, name, address (collected, needed for delivery, not shared, encrypted in transit,
  users can ask for deletion). No ads, no location, no contacts.
- Login for the review team: add a test phone number and code in Firebase
  (Authentication → Sign-in method → Phone → Phone numbers for testing) and give it to Google in "App access".

## Firebase (SMS login)

- Project: `kanverawfarms-a16ff`; `android/app/google-services.json` is for package `com.kanverawfarms`.
- Firebase → Project settings → Android app → add the SHA-1 and SHA-256 of every key that signs the app:
  the debug key, the upload key and, after the first upload, the **App signing key** from
  Play Console → Test and release → App integrity.
- Supabase → Authentication → Third-party Auth → Firebase with the project id above.
