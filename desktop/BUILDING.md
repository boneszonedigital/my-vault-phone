# My Vault desktop app (Windows), how to build

Electron app. Everything is saved to one encrypted file (default: Documents\My Vault\My Diary.vault).

    npm install
    npx electron-builder --win dir --x64
    node installer/seticon.mjs "dist/win-unpacked/My Vault.exe" build-icon.ico
    # then compile installer/installer.nsi with NSIS (makensis) -> dist/My-Vault-Setup-<version>.exe

Deliver the installer to the user as ONE .zip file.
Bump the version in package.json, installer/installer.nsi (VERSION, VIProductVersion) and installer/seticon.mjs.
app/planner.js is shared with the phone app at the repo root (the desktop copy saves ideas with
host.getData().items.push + changed()).
