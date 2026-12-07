# Paddock: a mod launcher for F1 Manager 2024 (v0.1)

## Use
1. Run `Paddock.exe`. It looks for the game in your Steam libraries; if it can't find it, pick the folder in Settings.
2. Delete (or move out) any mods you copied into `F1Manager24\Content\Paks` by hand.
3. Drop mod archives on the window, tick the ones you want, and order them. Lower in the list wins.
4. Press **Play modded** and leave Paddock open. Mod files are removed when the game closes.

## Releasing updates
1. Put this source on GitHub (a repository you own).
2. Change `version` in package.json, commit, then tag it: `git tag v0.2.0 && git push --tags`.
3. GitHub Actions builds `Paddock-Setup-<version>.exe` and publishes a release.
4. Installed copies of Paddock find it at startup and show "Restart to update" on Home.
Updates only work for the installed version (Paddock-Setup), not the portable exe.

## Overtake
Mods page > Browse Overtake opens the site in its own window. Log in and click Download yourself;
Paddock adds the file when the download finishes. It does not crawl or download on its own.

## Behaviour to know about
- Pak mods are renamed to `<name>_<100+n>_P` in the game folder to set load order.
- Save-file (`.sav`) mods are copied into your save folder once and are never overwritten or removed.
- "Separate saves" swaps the save folder per profile and takes a backup first (Paddock data > save-backups).
- Launching from Steam is only vanilla after Paddock has removed the mods. If something was interrupted, open Paddock.

## Develop
    npm install
    npm test
    npm start
    npm run build     # dist/Paddock.exe
