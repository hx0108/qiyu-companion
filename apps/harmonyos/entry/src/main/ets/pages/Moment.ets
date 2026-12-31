// Domestic "此刻". Keep the topic prompts and grouping in sync with
// apps/web/morning-album.js. A shortcut opens a draft and never sends it.
@Component
export struct Moment {
  @Prop roleName: string = ''
  @Prop art: Resource = $r('app.media.album_original')
  @Prop dark: boolean = false
  @Prop hideEnabled: boolean = true
  @Prop busy: boolean = false
  @Prop hasMessages: boolean = false
  @Prop canCall: boolean = false
  @Prop greeting: string = ''
  @Prop unreadCount: number = 0
  onHide: () => void = () => {}
  onChoose: () => void = () => {}
  onChat: () => void = () => {}
  onWeb: () => void = () => {}
  onShortcut: (key: string) => void = () => {}

  @State private pageWidth: number = 390
  @State private foodHidden: boolean = false
  @State private outingHidden: boolean = false

  private hello(): string {
    if (this.greeting) return this.greeting
    const hour = new Date().getHours()
    return hour < 11 ? '早上好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好'
  }

  private heroHeight(): number {
    return Math.min(365, Math.max(310, this.pageWidth * 0.86))
  }

  // Web's portrait uses object-position at 26% (day) or 29% (night).
  // The original default photo is 216x270, the six album photos 216x324.
  private photoHeight(): number {
    const ratio = this.art.id === $r('app.media.album_original').id ? 1.25 : 1.5
    return Math.max(this.heroHeight(), this.pageWidth * ratio)
  }

  @Builder
  tool(icon: Resource, label: string, conceal: boolean) {
    Stack({ alignContent: Alignment.TopEnd }) {
      Image(icon).width(conceal ? 44 : 40).height(conceal ? 44 : 40)
        .fillColor(this.dark ? '#FFCEB9' : conceal ? '#85432C' : '#46372E')
        .padding(conceal ? 11 : 9).borderRadius(22)
        .backgroundColor(this.dark ? '#342923' : '#FFF8EF')
        .border({ width: 1, color: conceal ? '#AD765C' : '#AA8E77', radius: 22 })
        .margin(conceal ? 0 : 2)
      if (!conceal && this.unreadCount > 0) {
        Row().width(10).height(10).borderRadius(5).backgroundColor('#C44832')
          .border({ width: 1, color: '#FFF8EF', radius: 5 }).margin({ top: 4, right: 4 })
      }
    }.width(44).height(44).accessibilityText(label)
      .enabled(conceal || !this.busy)
      .onClick(() => {
        if (conceal) this.onHide()
        else this.onShortcut('open-notifications')
      })
  }

  @Builder
  identity() {
    Row({ space: 6 }) {
      Row({ space: 8 }) {
        Image(this.art).objectFit(ImageFit.Cover).width(40).height(40).borderRadius(20)
          .margin({ left: 2 })
        Column() {
          Text(this.roleName).fontSize(16).fontWeight(FontWeight.Medium)
            .fontColor(this.dark ? '#FFF4E8' : '#372C25')
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(this.hello()).fontSize(12).fontColor(this.dark ? '#FFF4E8' : '#6C5547').maxLines(1)
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      }.height(44).padding({ right: 12 }).borderRadius(24).layoutWeight(1)
        .backgroundColor(this.dark ? '#80302622' : '#F0FFF8EE')
        .accessibilityText('切换角色，当前' + this.roleName).enabled(!this.busy)
        .onClick(() => { this.onChoose() })
      this.tool($r('app.media.home_bell'), '查看消息', false)
      if (this.hideEnabled) {
        this.tool($r('app.media.home_hide'), '一键隐藏', true)
      }
    }.height(60).width('100%').padding({ left: 20, right: 20 })
  }

  @Builder
  hero() {
    Stack({ alignContent: Alignment.TopStart }) {
      Image(this.art).width('100%').height(this.photoHeight()).objectFit(ImageFit.Cover)
        .accessibilityLevel('no')
        .position({ x: 0, y: (this.heroHeight() - this.photoHeight()) * (this.dark ? 0.29 : 0.26) })
      if (this.dark) {
        Column().width('100%').height('100%')
          .linearGradient({ direction: GradientDirection.Top,
            colors: [['#302622', 0], ['#A8302622', 0.28], ['#1C302622', 0.7], ['#63302622', 1]] })
      } else {
        Column().width('100%').height('100%')
          .linearGradient({ direction: GradientDirection.Right,
            colors: [['#C2FFF8EE', 0], ['#00FFF8EE', 0.65]] })
        Column().width('100%').height('100%')
          .linearGradient({ direction: GradientDirection.Top,
            colors: [['#F3E8D8', 0], ['#DFF3E8D8', 0.13], ['#00F3E8D8', 0.62]] })
      }
      Column() {
        this.identity()
        Blank()
        Row({ space: 12 }) {
          Text('今天，想和我\n分享些什么？')
            .layoutWeight(1).fontSize(this.pageWidth <= 360 ? 24 : 32).fontWeight(FontWeight.Bold)
            .lineHeight(this.pageWidth <= 360 ? 31 : 41).letterSpacing(-1)
            .maxLines(2).minFontSize(19).maxFontSize(this.pageWidth <= 360 ? 24 : 32)
            .fontColor(this.dark ? '#FFF4E8' : '#372C25')
          Button() {
            Text('和' + this.roleName + '聊聊').fontSize(14).fontWeight(FontWeight.Medium)
              .fontColor(this.dark ? '#493025' : '#FFFAF5')
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }.height(50).borderRadius(25).padding({ left: 16, right: 16 })
            .constraintSize({ maxWidth: Math.min(136, Math.max(104, this.pageWidth * 0.30)) })
            .backgroundColor(this.dark ? '#FFE8D1' : '#995033')
            .enabled(!this.busy).onClick(() => { this.onChat() })
        }.width('100%').padding({ left: 20, right: 20, bottom: 18 })
      }.width('100%').height('100%')
    }.width('100%').height(this.heroHeight()).clip(true)
  }

  @Builder
  action(icon: Resource, label: string, key: string, available: boolean) {
    Column({ space: 6 }) {
      Image(icon).width(32).height(32).objectFit(ImageFit.Contain)
        .fillColor(this.dark ? '#EFBF96' : '#944B32')
      Text(label).fontSize(14).maxLines(1).minFontSize(11).maxFontSize(14)
        .fontColor(this.dark ? '#FFF4E8' : '#372C25')
    }.height(96).layoutWeight(1).justifyContent(FlexAlign.Center).padding({ bottom: 8 })
      .opacity(available ? 1 : 0.45).accessibilityText(label).enabled(available && !this.busy)
      .onClick(() => { this.onShortcut(key) })
  }

  @Builder
  topic(food: boolean) {
    Stack({ alignContent: Alignment.TopEnd }) {
      Column() {
        // One two-panel image, copied directly from the Web album.
        Stack({ alignContent: food ? Alignment.Start : Alignment.End }) {
          Image($r('app.media.home_topics')).width('200%').height(94)
            .objectFit(ImageFit.Cover).accessibilityLevel('no')
        }.width('100%').height(94).clip(true)
        Text(food ? '来碗清汤面' : '周末沿河走走')
          .fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.dark ? '#F5ECE1' : '#392F27')
          .lineHeight(25).padding({ top: 8, bottom: 8, left: 12, right: 12 }).width('100%')
      }.backgroundColor(this.dark ? '#413B33' : food ? '#F0DECD' : '#E3E6D7')
        .width('100%').enabled(!this.busy).onClick(() => { this.onShortcut(food ? 'food' : 'outing') })
      Stack() {
        Text('×').fontColor(this.dark ? '#F5ECE1' : '#46372E').fontSize(20)
          .textAlign(TextAlign.Center).width(28).height(28).borderRadius(14)
          .backgroundColor(this.dark ? '#342923' : '#FFF8EE')
          .border({ width: 1, color: '#66796858', radius: 14 })
      }.height(44).width(44).accessibilityText(food ? '暂时不看美食推荐' : '暂时不看周边出游')
        .onClick(() => {
          if (food) this.foodHidden = true
          else this.outingHidden = true
        })
    }.layoutWeight(1).borderRadius(15).clip(true)
  }

  build() {
    Scroll() {
      Column() {
        this.hero()
        Row() {
          this.action($r('app.media.home_voice'), '语音陪伴', 'start-call', this.canCall)
          this.action($r('app.media.home_moment'), '分享瞬间', 'share-moment', true)
          this.action($r('app.media.home_play'), '游戏', 'open-activities', true)
          this.action($r('app.media.home_room'), '多人聊天', 'room-list', true)
        }.width('100%').padding({ left: 20, right: 20 })
        Column() {
          if (this.hasMessages && (!this.foodHidden || !this.outingHidden)) {
            Row({ space: 12 }) {
              if (!this.foodHidden) {
                this.topic(true)
              }
              if (!this.outingHidden) {
                this.topic(false)
              }
              if (this.foodHidden || this.outingHidden) {
                Blank().layoutWeight(1)
              }
            }.width('100%').alignItems(VerticalAlign.Top)
          }
        }.width('100%').padding({ top: 16, left: 20, right: 20, bottom: 106 })
          .borderRadius({ topLeft: 22, topRight: 22 })
          .backgroundColor(this.dark ? '#2E2925' : '#FAF5EB')
          .margin({ top: 10 }).layoutWeight(0)
      }.width('100%').backgroundColor(this.dark ? '#302622' : '#F3E8D8')
    }.width('100%').height('100%').align(Alignment.Top).scrollBar(BarState.Off)
      .backgroundColor(this.dark ? '#2E2925' : '#FAF5EB')
      .onAreaChange((oldArea: Area, area: Area) => { this.pageWidth = Number(area.width) })
  }
}
