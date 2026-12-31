import { UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { DEBUG } from 'BuildProfile';

export default class EntryAbility extends UIAbility {
  onCreate(want: Want): void {
    // Opt-in, in-memory test signal. Never inspect the web content for a cover check.
    if (DEBUG && want.parameters?.['qiyuCoverCheck'] === 'once') {
      AppStorage.setOrCreate('qiyuCoverCheck', true);
    }
  }

  async onWindowStageCreate(stage: window.WindowStage): Promise<void> {
    try {
      await stage.loadContent('pages/Index');
    } catch {
      hilog.error(0x0000, 'Qiyu', 'Unable to open the start page.');
    }
  }
}
