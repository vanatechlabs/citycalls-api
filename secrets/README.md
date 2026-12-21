# backend/secrets

Drop the Firebase **service-account key** here to turn on phone pop-ups
(push notifications). No `.env` change is needed.

1. Firebase Console → project **citycalls** → Project settings → Service accounts.
2. Click **Generate new private key**. A file like
   `citycalls-firebase-adminsdk-xxxxx-xxxxxxxxxx.json` downloads.
3. Put that file in this folder as it is (any name ending in `.json`).
4. Restart the backend. Admin → Notifications shows "Phone pop-ups on".

This is NOT `google-services.json` (that one belongs to the mobile apps).

Every `.json` here is git-ignored, so the key never lands in the repository.
If the server builds from git, the file is not there: copy it to the server's
`backend/secrets/`, or upload it once in Admin → Notifications → Phone
pop-ups instead (stored encrypted in the database).
