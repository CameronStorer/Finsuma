import { app } from 'electron';
import { existsSync } from 'fs';
import path from 'path';

// Finsuma: the app is now Satsuma Player, which changes Electron's default userData folder.
// Keep using the old "Finsuma" folder when it exists so updates keep servers, settings and
// themes. index.ts imports this first, before any module reads userData.
const legacyUserDataPath = path.join(app.getPath('appData'), 'Finsuma');

if (existsSync(legacyUserDataPath)) {
    app.setPath('userData', legacyUserDataPath);
}
