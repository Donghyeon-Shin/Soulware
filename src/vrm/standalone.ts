import { app } from 'electron';
import { createVrmWindow } from './index';

// 음성 패널 없이 아바타만 실행한다.
app.whenReady().then(() => {
  createVrmWindow(process.argv.includes('--preview') ? 'preview' : 'desktop');
});

app.on('window-all-closed', () => app.quit());
