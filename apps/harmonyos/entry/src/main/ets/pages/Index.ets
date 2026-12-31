import { webview } from '@kit.ArkWeb'
import { hilog } from '@kit.PerformanceAnalysisKit'
import { EMAIL_HOME, isSitePage } from '../data/Site'

@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController()
  private ready: boolean = false
  @State covered: boolean = false
  @State problem: boolean = false
  @State crashed: boolean = false
  @State loading: boolean = true

  private block(request: WebResourceRequest): boolean {
    return request.isMainFrame() && !isSitePage(request.getRequestUrl())
  }

  private failed(request: WebResourceRequest): void {
    if (!request.isMainFrame() || this.block(request)) return
    this.loading = false
    this.problem = true
  }

  private retry(): void {
    if (this.covered || !this.problem) return
    this.loading = true
    this.problem = false
    if (this.crashed) {
      this.controller = new webview.WebviewController()
      this.crashed = false
      return
    }
    try {
      this.controller.loadUrl(EMAIL_HOME)
    } catch {
      this.loading = false
      this.problem = true
    }
  }

  private mute(value: boolean): void {
    if (!this.ready) return
    try {
      this.controller.setAudioMuted(value)
    } catch {
      this.problem = true
    }
  }

  onPageHide(): void {
    this.covered = true
    this.mute(true)
  }

  private reveal(): void {
    this.mute(false)
    this.covered = false
  }

  onBackPress(): boolean {
    if (!this.ready || this.covered || this.problem) return false
    try {
      if (!this.controller.accessBackward()) return false
      this.controller.backward()
    } catch {
      this.problem = true
    }
    return true
  }

  @Builder
  cover() {
    Column({ space: 20 }) {
      Image($r('app.media.dm_lock')).width(72).height(72)
      Text('画面已隐藏').fontColor('#312521').fontSize(21).fontWeight(FontWeight.Bold)
      Text('仅遮挡画面，无需验证即可查看。').fontSize(14).fontColor('#796B63')
      Button('显示画面').backgroundColor('#BC4834').fontColor(Color.White)
        .height(50).width('100%').margin({ top: 12 }).onClick(() => { this.reveal() })
        .onAreaChange((_old: Area, area: Area) => {
          if (this.covered && AppStorage.get<boolean>('qiyuCoverCheck') && Number(area.width) > 0) {
            const ui = this.getUIContext()
            const x = Math.round(ui.vp2px(Number(area.globalPosition.x) + Number(area.width) / 2))
            const y = Math.round(ui.vp2px(Number(area.globalPosition.y) + Number(area.height) / 2))
            hilog.info(0x0000, 'QiyuCover', 'target %{public}d %{public}d', x, y)
          }
        })
        .onDisAppear(() => {
          if (!this.covered && AppStorage.get<boolean>('qiyuCoverCheck')) {
            AppStorage.delete('qiyuCoverCheck')
            hilog.info(0x0000, 'QiyuCover', this.problem ? 'removed-with-error' : 'restored')
          }
        })
    }.width('100%').height('100%').padding(30).justifyContent(FlexAlign.Center)
      .backgroundColor('#FBF8F4').hitTestBehavior(HitTestMode.Default)
  }

  build() {
    Stack() {
      if (!this.crashed) {
        Web({ src: EMAIL_HOME, controller: this.controller })
          .width('100%').height('100%')
          .javaScriptAccess(true).domStorageAccess(true)
          .fileAccess(false).geolocationAccess(false).mixedMode(MixedMode.None)
          .multiWindowAccess(false).allowWindowOpenMethod(false)
          .keyboardAvoidMode(WebKeyboardAvoidMode.RESIZE_VISUAL)
          .onControllerAttached(() => {
            this.ready = true
            if (this.covered) this.mute(true)
          })
          .onLoadIntercept((event: OnLoadInterceptEvent) => this.block(event.data))
          .onOverrideUrlLoading((request: WebResourceRequest) => this.block(request))
          .onPageBegin((event: OnPageBeginEvent) => {
            if (isSitePage(event.url)) this.problem = false
          })
          .onPageVisible((event: OnPageVisibleEvent) => {
            if (isSitePage(event.url)) this.loading = false
          })
          .onPageEnd((event: OnPageEndEvent) => {
            if (isSitePage(event.url)) this.loading = false
          })
          .onErrorReceive((event: OnErrorReceiveEvent) => { this.failed(event.request) })
          .onHttpErrorReceive((event: OnHttpErrorReceiveEvent) => {
            if (event.response.getResponseCode() >= 400) this.failed(event.request)
          })
          .onRenderExited(() => {
            this.ready = false
            this.loading = false
            this.problem = true
            this.crashed = true
          })
          .enabled(!this.covered && !this.problem)
          .accessibilityLevel(this.covered || this.problem ? 'no-hide-descendants' : 'auto')
      }
      if (this.covered) {
        this.cover()
      } else if (this.problem) {
        Column({ space: 18 }) {
          Text('暂时无法打开栖语').fontSize(21).fontColor('#312521').fontWeight(FontWeight.Medium)
          Button('重新打开').height(48).width(176).backgroundColor('#BC4834').fontColor(Color.White)
            .onClick(() => { this.retry() })
        }.height('100%').width('100%').backgroundColor('#FBF8F4').justifyContent(FlexAlign.Center)
      } else if (this.loading) {
        LoadingProgress().width(36).height(36).color('#376E57').hitTestBehavior(HitTestMode.None)
      }
    }.width('100%').height('100%').backgroundColor('#FBF5EC')
  }
}
