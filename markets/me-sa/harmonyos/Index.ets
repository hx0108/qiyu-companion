import { webview } from '@kit.ArkWeb'
import { hilog } from '@kit.PerformanceAnalysisKit'
import { HOME, isPage } from '../data/Site'

@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController()
  private ready: boolean = false
  private entry: string = HOME
  private timer: number = -1
  @State inBackground: boolean = false
  @State problem: boolean = false
  @State crashed: boolean = false
  @State loading: boolean = true

  private block(request: WebResourceRequest): boolean {
    return request.isMainFrame() && !isPage(request.getRequestUrl())
  }

  private cancelTimer(): void {
    if (this.timer !== -1) clearTimeout(this.timer)
    this.timer = -1
  }

  private waitForPage(): void {
    this.cancelTimer()
    this.timer = setTimeout(() => {
      if (this.loading && !this.inBackground) this.fail()
    }, 30000)
  }

  aboutToDisappear(): void {
    this.cancelTimer()
  }

  private started(url: string): void {
    if (!isPage(url)) return
    this.entry = url
    this.loading = true
    this.problem = false
    this.waitForPage()
  }

  private shown(url: string): void {
    if (!isPage(url) || this.problem || !this.loading) return
    this.cancelTimer()
    this.loading = false
    hilog.info(0x0000, 'QiyuME', 'document-visible')
  }

  private fail(): void {
    this.cancelTimer()
    this.loading = false
    this.problem = true
    hilog.info(0x0000, 'QiyuME', 'document-unavailable')
  }

  private failed(request: WebResourceRequest): void {
    if (!request.isMainFrame() || this.block(request)) return
    this.fail()
  }

  private exited(): void {
    this.ready = false
    this.crashed = true
    this.fail()
  }

  private retry(): void {
    if (this.inBackground || !this.problem) return
    this.loading = true
    this.problem = false
    if (this.crashed) {
      this.controller = new webview.WebviewController()
      this.crashed = false
      return
    }
    try {
      this.controller.loadUrl(this.entry)
      this.waitForPage()
    } catch {
      this.fail()
    }
  }

  private mute(value: boolean): void {
    if (!this.ready) return
    try {
      this.controller.setAudioMuted(value)
    } catch {
      this.fail()
    }
  }

  onPageHide(): void {
    this.inBackground = true
    this.cancelTimer()
    this.mute(true)
  }

  onPageShow(): void {
    this.inBackground = false
    this.mute(false)
    if (this.ready && this.loading) this.waitForPage()
  }

  onBackPress(): boolean {
    if (!this.ready || this.inBackground || this.problem) return false
    try {
      if (!this.controller.accessBackward()) return false
      this.controller.backward()
    } catch {
      this.fail()
    }
    return true
  }

  build() {
    Stack() {
      if (!this.crashed) {
        Web({ src: this.entry, controller: this.controller })
          .width('100%').height('100%')
          .javaScriptAccess(true).domStorageAccess(true)
          .fileAccess(false).geolocationAccess(false).mixedMode(MixedMode.None)
          .multiWindowAccess(false).allowWindowOpenMethod(false)
          .keyboardAvoidMode(WebKeyboardAvoidMode.RESIZE_VISUAL)
          .onControllerAttached(() => {
            this.ready = true
            if (this.inBackground) this.mute(true)
            else if (this.loading) this.waitForPage()
          })
          .onLoadIntercept((event: OnLoadInterceptEvent) => this.block(event.data))
          .onOverrideUrlLoading((request: WebResourceRequest) => this.block(request))
          .onPageBegin((event: OnPageBeginEvent) => { this.started(event.url) })
          .onPageVisible((event: OnPageVisibleEvent) => { this.shown(event.url) })
          .onPageEnd((event: OnPageEndEvent) => { this.shown(event.url) })
          .onErrorReceive((event: OnErrorReceiveEvent) => { this.failed(event.request) })
          .onHttpErrorReceive((event: OnHttpErrorReceiveEvent) => {
            if (event.response.getResponseCode() >= 400) this.failed(event.request)
          })
          .onRenderExited(() => { this.exited() })
          .enabled(!this.inBackground && !this.problem)
          .accessibilityLevel(this.inBackground || this.problem ? 'no-hide-descendants' : 'auto')
      }
      if (this.inBackground) {
        Column().height('100%').width('100%').backgroundColor('#FFF8EC')
      } else if (this.problem) {
        Column({ space: 14 }) {
          Text('تعذّر فتح سَمَرنا').fontSize(22).fontColor('#104C45').fontWeight(FontWeight.Medium)
          Text('Samarna is unavailable').fontSize(16).fontColor('#52665D')
          Button('إعادة المحاولة  ·  Try again').height(50).width('90%').constraintSize({ maxWidth: 320 })
            .backgroundColor('#104C45').fontColor(Color.White).margin({ top: 12 })
            .onClick(() => { this.retry() })
        }.height('100%').width('100%').backgroundColor('#FFF8EC').justifyContent(FlexAlign.Center)
      } else if (this.loading) {
        LoadingProgress().width(36).height(36).color('#104C45').hitTestBehavior(HitTestMode.None)
      }
    }.width('100%').height('100%').backgroundColor('#FFF8EC')
  }
}
