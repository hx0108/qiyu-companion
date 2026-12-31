import { common } from '@kit.AbilityKit'
import { preferences } from '@kit.ArkData'

// These two display preferences belong to the device and outlive sign-out.
const STORE_NAME: string = 'qiyu_appearance'

export function readAppearance(context: common.UIAbilityContext): number {
  try {
    const store = preferences.getPreferencesSync(context, { name: STORE_NAME })
    const dark = store.getSync('dark', false) === true
    const hideEnabled = store.getSync('hideEnabled', true) !== false
    return (dark ? 1 : 0) | (hideEnabled ? 2 : 0)
  } catch {
    throw new Error('外观偏好读取失败，已使用默认外观。')
  }
}

export async function saveAppearance(context: common.UIAbilityContext, dark: boolean, hideEnabled: boolean): Promise<void> {
  try {
    const store = preferences.getPreferencesSync(context, { name: STORE_NAME })
    store.putSync('dark', dark)
    store.putSync('hideEnabled', hideEnabled)
    await store.flush()
  } catch {
    throw new Error('保存外观设置失败，请重试。')
  }
}
