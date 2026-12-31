// The domestic v7 profile is composed from the album profile and the
// preferences inserted by the story navigation. No account identifiers here.
@Component
export struct Profile {
  @Prop roleName: string = ''
  @Prop art: Resource = $r('app.media.album_original')
  @Prop dark: boolean = false
  @Prop busy: boolean = false
  @Prop hideEnabled: boolean = true
  onHide: () => void = () => {}
  onAction: (key: string) => void = () => {}

  private ink(): string {
    return this.dark ? '#F5ECE1' : '#3C3027'
  }

  private accent(): string {
    return this.dark ? '#FFA88F' : '#B94734'
  }

  private rule(): string {
    return this.dark ? '#594C42' : '#E5D7C6'
  }

  private sheet(): string {
    return this.dark ? '#352D28' : '#FFFAF4'
  }

  @Builder
  header() {
    Row() {
      Text('我的').fontSize(22).fontWeight(FontWeight.Bold).letterSpacing(-0.7)
        .fontColor(this.ink()).layoutWeight(1)
      if (this.hideEnabled) {
        Image($r('app.media.home_hide')).width(44).height(44).padding(12)
          .fillColor(this.ink()).accessibilityText('一键隐藏').onClick(() => { this.onHide() })
      }
    }.width('100%').height(54).margin({ bottom: 12 })
    Row({ space: 21 }) {
      Image(this.art).width(64).height(64).objectFit(ImageFit.Cover).borderRadius(32)
      Column({ space: 4 }) {
        Text(this.roleName).fontSize(20).lineHeight(28).fontWeight(FontWeight.Medium)
          .fontColor(this.ink()).letterSpacing(-0.7).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Text('当前陪伴角色').fontSize(12).lineHeight(18).fontColor(this.dark ? '#CEBCAC' : '#776650')
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.width('100%').height(64).enabled(!this.busy)
      .accessibilityText('查看' + this.roleName + '的角色档案')
      .onClick(() => { this.onAction('role') })
  }

  @Builder
  preference(icon: Resource, label: string, key: string) {
    Row({ space: 12 }) {
      Image(icon).width(20).height(20).fillColor(this.accent())
      Text(label).fontSize(16).fontColor(this.dark ? '#FFF8F0' : '#29221C')
        .lineHeight(24).layoutWeight(1)
      if (key === 'hide-toggle') {
        Row() {
          Row().width(19).height(19).backgroundColor(Color.White).borderRadius(10)
        }.width(42).height(25).padding(3).borderRadius(13)
          .justifyContent(this.hideEnabled ? FlexAlign.End : FlexAlign.Start)
          .backgroundColor(this.hideEnabled ? '#B94734' : '#8C807A')
      } else {
        Image($r('app.media.me_chevron')).width(16).height(16)
          .fillColor(this.dark ? '#CEBCAC' : '#796D65')
      }
    }.width('100%').constraintSize({ minHeight: 56 }).enabled(!this.busy)
      .accessibilityText(key === 'hide-toggle' ? label + (this.hideEnabled ? '，已开启' : '，已关闭') : label)
      .onClick(() => { this.onAction(key) })
  }

  @Builder
  preferences() {
    Column() {
      this.preference($r('app.media.me_user'), '选择出演角色', 'roles')
      Divider().strokeWidth(1).color(this.dark ? '#594C42' : '#EBE3DA')
      this.preference(this.dark ? $r('app.media.me_sun') : $r('app.media.me_moon'),
        this.dark ? '切换到日间模式' : '切换到夜间模式', 'dark')
      Divider().strokeWidth(1).color(this.dark ? '#594C42' : '#EBE3DA')
      this.preference($r('app.media.home_hide'), '显示一键隐藏入口', 'hide-toggle')
      Divider().strokeWidth(1).color(this.dark ? '#594C42' : '#EBE3DA')
      this.preference($r('app.media.me_shield'), '剧情与隐私', 'privacy')
    }.width('100%').padding({ top: 10, bottom: 10, left: 17, right: 17 })
      .border({ width: 1, radius: 18, color: this.dark ? '#594C42' : '#EBE3DA' })
      .backgroundColor(this.dark ? '#362E29' : '#FFFFFF')
      .shadow({ radius: 15, color: '#08352516', offsetY: 4 })
      .margin({ top: 24, bottom: 12 })
  }

  @Builder
  shortcut(icon: Resource, label: string, key: string) {
    Row({ space: 7 }) {
      Image(icon).width(16).height(16).fillColor(this.dark ? '#FFA88F' : '#93472F')
      Text(label).fontSize(14).fontColor(this.ink())
    }.height(52).justifyContent(FlexAlign.Center).layoutWeight(1)
      .enabled(!this.busy).onClick(() => { this.onAction(key) })
  }

  @Builder
  heading(label: string) {
    Text(label).fontSize(18).fontWeight(FontWeight.Medium).lineHeight(25)
      .fontColor(this.ink()).letterSpacing(-0.4).width('100%').margin({ top: 16, bottom: 8 })
  }

  @Builder
  link(icon: Resource, label: string, key: string) {
    Row({ space: 16 }) {
      Image(icon).width(16).height(16).fillColor(this.accent())
      Text(label).fontSize(16).fontColor(this.ink()).lineHeight(24).layoutWeight(1)
    }.width('100%').constraintSize({ minHeight: 52 }).padding({ left: 4 })
      .enabled(!this.busy).onClick(() => { this.onAction(key) })
  }

  build() {
    Scroll() {
      Column() {
        this.header()
        this.preferences()
        Row({ space: 12 }) {
          this.shortcut($r('app.media.me_clock'), '人格版本', 'versions')
          this.shortcut($r('app.media.me_calendar'), '陪伴计划', 'plans')
        }.width('100%')
        Divider().strokeWidth(1).color(this.rule())
        this.heading('陪伴偏好')
        Column() {
          this.link($r('app.media.me_bell'), '主动消息与静默时间', 'proactive')
        }.width('100%').padding({ left: 16, right: 16 }).backgroundColor(this.sheet())
          .border({ width: 1, color: this.rule(), radius: 14 })
        this.heading('账户与支持')
        Column() {
          this.link($r('app.media.me_spark'), '试用与可用能力', 'subscription')
          Divider().strokeWidth(1).color(this.rule())
          this.link($r('app.media.me_archive'), '数据与隐私', 'data')
          Divider().strokeWidth(1).color(this.rule())
          this.link($r('app.media.me_shield'), '帮助与反馈', 'safety')
          Divider().strokeWidth(1).color(this.rule())
          this.link($r('app.media.me_user'), '我的账号', 'account')
        }.width('100%').padding({ left: 16, right: 16 }).backgroundColor(this.sheet())
          .border({ width: 1, color: this.rule(), radius: 14 })
        Button('退出登录').fontSize(16).fontColor(this.accent()).width('100%').height(50)
          .backgroundColor(this.sheet()).border({ width: 1, color: this.rule(), radius: 14 })
          .margin({ top: 20 }).enabled(!this.busy).onClick(() => { this.onAction('logout') })
      }.width('100%').padding({ left: 20, right: 20, bottom: 112 })
    }.width('100%').height('100%').align(Alignment.Top).scrollBar(BarState.Off)
      .backgroundColor(this.dark ? '#2C2420' : '#FBF6EE')
  }
}
