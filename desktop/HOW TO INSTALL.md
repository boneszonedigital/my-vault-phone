# My Vault: how to install (Windows)

## Install

1. **Download** `My-Vault-Setup-1.0.0.exe` and save it to your **Downloads** folder.
2. **Double-click** it.
3. Windows will probably show a blue box saying **"Windows protected your PC"**.
   This happens with any program that isn't registered with Microsoft. It's normal for a homemade app.
   - Click **More info**.
   - Click **Run anyway**.
4. Click **Install**, then **Finish**. My Vault opens automatically.
   No administrator password is needed.

You'll now have a **My Vault** icon on your desktop and in the Start menu.

## First time you open it

- Choose a password (at least 8 characters) and type it twice.
- ⚠️ **Write the password down and keep it somewhere safe.** There is no "forgot password".
  Without it, nobody can open the diary, including you.

## Where your diary is kept

Everything (journal entries, personal info, notes and photos) is in **one encrypted file**:

```
Documents\My Vault\My Diary.vault
```

- It saves automatically as you type.
- Anyone who opens that file without your password just sees scrambled data.
- Windows also keeps the previous version next to it as `My Diary.vault.bak`, just in case.
- To see the file, click **📁 Show vault file** in the app.

## Backups (please do this!)

If your computer dies, the diary dies with it unless you have a copy.

- Click **💾 Save a backup copy** once a week or so, and save it to a **USB stick**.
- The backup is encrypted too, so it's safe to keep anywhere.
- To get it back (for example on a new computer), install My Vault and click
  **Restore from backup file** on the unlock screen.

## Good to know

- **Locks itself** after 10 minutes of inactivity, and whenever you lock Windows (Win+L) or the computer sleeps.
- **Photos:** click **📷 Add photos**, drag pictures onto an entry, or paste with Ctrl+V.
  Photos are shrunk to a sensible size, and hidden data inside them (such as the GPS location where they were taken) is removed.
  iPhone "HEIC" photos need to be JPG first. On the iPhone, go to Settings › Camera › Formats › **Most Compatible**.
- **Keyboard shortcuts:** Ctrl+N new entry · Ctrl+F search · Ctrl+S save now · Ctrl+L lock.
- **Used the browser version (my-vault.html)?** In that version, click "Download backup", then in My Vault
  click **📥 Import from browser version** and choose that file.
- **No internet, ever.** The app blocks all network connections.

## Uninstall

Windows Settings › Apps › **My Vault** › Uninstall.
This removes the program only. **Your diary file in Documents\My Vault is not deleted.**
