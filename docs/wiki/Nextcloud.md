# Backing up photos to Nextcloud

Under **Settings → Cloud backup**, choose **Nextcloud**. Alternatively the photos can go to an [S3 storage](S3); only one storage is active at a time. Photobox always uploads the original without banner and without capture metadata.

## With a user (recommended)

1. Create a separate Nextcloud user just for the Photobox and an **app password** for it.
2. Enter the Nextcloud address, the user and the app password, and press "Test sign-in".
3. Pick the target folder with "Choose folder". Folders shared with the user appear there too.
4. Optionally a subfolder per party day is created, such as `2026-12-03 Party` (until the day change in the morning the previous day counts).

## With a share link

Enter the link of a share with upload permission. All photos land directly in the shared folder; date and party are in the file name. Folders cannot be browsed this way.

## Queue

Uploads run in the background. If the Nextcloud is unreachable, the photo stays in the queue and is retried with growing intervals. Status and last error are shown in the settings, and the overview shows a notice. "Catch up on earlier photos" queues all existing photos, "Retry now" retries failed uploads right away.

## Password and network

- The password is stored encrypted with AES-256-GCM (key from `secret.key` in the data folder) and never shown or returned again. Alternatively it comes from `PHOTOBOX_NEXTCLOUD_PASS`.
- Photobox needs outgoing HTTPS to the Nextcloud. Redirects are not followed, so the password never goes to another address.
- If a photo is deleted in Photobox, the copy in the Nextcloud stays.
- If the backup is on, the privacy policy template mentions it. Fill in where your Nextcloud is hosted.
