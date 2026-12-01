import { webview } from '@kit.ArkWeb';

@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();
  private ready: boolean = false;

  onBackPress(): boolean {
    if (this.ready && this.controller.accessBackward()) {
      this.controller.backward();
      return true;
    }
    return false;
  }

  build() {
    Web({ src: 'https://qiyu.qualisense.top/', controller: this.controller })
      .javaScriptAccess(true)
      .domStorageAccess(true)
      .fileAccess(false)
      .onControllerAttached(() => { this.ready = true; })
      .width('100%')
      .height('100%')
  }
}
