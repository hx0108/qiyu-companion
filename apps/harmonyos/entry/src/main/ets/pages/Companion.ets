import { ChatLine } from '../data/PrivateApi'

@Component
export struct Companion {
  @Prop roleName: string = ''
  @Prop art: Resource = $r('app.media.album_original')
  @Prop dark: boolean = false
  @Prop busy: boolean = false
  @Prop ready: boolean = false
  @Prop sending: boolean = false
  @Prop hideEnabled: boolean = true
  @Prop @Watch('replaceHistory') lines: ChatLine[] = []
  @Prop draft: string = ''
  scroller: Scroller = new Scroller()
  onAction: (key: string) => void = () => {}
  onHide: () => void = () => {}
  onDraft: (value: string) => void = () => {}
  onSend: () => void = () => {}
  onKeyboard: (open: boolean) => void = () => {}

  @State private editing: boolean = false
  @State private revision: number = 0

  // A revoked source can change an existing message without changing its ID.
  // Rebuild the visible rows without including any message body in the key.
  private replaceHistory(): void {
    this.revision++
  }

  private setEditing(open: boolean): void {
    if (open === this.editing) return
    this.editing = open
    this.onKeyboard(open)
  }

  private dayLabel(date: string): string {
    const now = new Date()
    const today = now.getFullYear() + '年' + (now.getMonth() + 1) + '月' + now.getDate() + '日'
    return date === today ? '今天' : date
  }

  private canSend(): boolean {
    return this.ready && !this.busy && !this.sending && this.draft.trim().length > 0
  }

  private ink(): string {
    return this.dark ? '#FFF4EB' : '#3B312C'
  }

  @Builder
  header() {
    Row({ space: 12 }) {
      Row({ space: 16 }) {
        Image(this.art).width(44).height(44).objectFit(ImageFit.Cover).borderRadius(22)
          .border({ width: 1, radius: 22, color: '#99FFF8EF' })
        Text(this.roleName).fontSize(16).fontWeight(FontWeight.Bold).fontColor(Color.White)
          .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          .textShadow({ radius: 5, color: '#26150E', offsetY: 1 })
      }.layoutWeight(1).height(44).enabled(!this.busy).accessibilityText('查看' + this.roleName + '的角色档案')
        .onClick(() => { this.onAction('role') })
      Stack() {
        Image($r('app.media.dm_more')).width(40).height(40).padding(9)
          .border({ width: 1, color: '#AA8E77', radius: 20 })
          .fillColor(this.dark ? '#FFCEB9' : '#894330')
          .backgroundColor(this.dark ? '#342923' : '#FFF9F1')
      }.width(44).height(44).enabled(!this.busy)
        .accessibilityText('陪伴选项').onClick(() => { this.onAction('menu') })
      if (this.hideEnabled) {
        Image($r('app.media.home_hide')).width(44).height(44).padding(11)
          .border({ width: 1, color: '#AD765C', radius: 22 })
          .fillColor(this.dark ? '#FFCEB9' : '#85432C')
          .backgroundColor(this.dark ? '#342923' : '#FFF8EF')
          .accessibilityText('一键隐藏').onClick(() => { this.onHide() })
      }
    }.width('100%').height(60).padding({ left: 20, right: 20 })
  }

  @Builder
  day(label: string) {
    Text(label).fontSize(12).fontColor(this.ink()).textAlign(TextAlign.Center)
      .height(28).borderRadius(14).padding({ left: 12, right: 12 })
      .backgroundColor(this.dark ? '#352923' : '#FFFAF7').margin({ bottom: 23 })
  }

  @Builder
  message(line: ChatLine) {
    if (line.kind === 'system' || line.kind === 'unavailable' || line.kind === 'call') {
      Text(line.kind === 'unavailable' ? '这条消息已不可用。' : line.text)
        .fontSize(14).lineHeight(21).fontColor(this.ink()).textAlign(TextAlign.Center)
        .constraintSize({ maxWidth: '92%' }).padding({ top: 6, bottom: 6, left: 14, right: 14 })
        .borderRadius(16).backgroundColor(this.dark ? '#F2352923' : '#F2FFFAF4')
    } else {
      Row() {
        if (line.mine) {
          Text(line.text).fontSize(16).lineHeight(24)
            .fontColor(this.dark ? '#F6F2ED' : '#272522')
            .backgroundColor(this.dark ? '#643B33' : '#F5E7E3').borderRadius(18)
            .padding({ left: 14, right: 14, top: 10, bottom: 10 })
            .constraintSize({ maxWidth: '86%' })
        } else {
          Text(line.text).fontSize(16).lineHeight(24).fontColor(this.ink())
            .backgroundColor(this.dark ? '#352923' : '#F7F2EE')
            .borderRadius({ topLeft: 23, topRight: 23, bottomLeft: 5, bottomRight: 23 })
            .padding({ left: 18, right: 18, top: 15, bottom: 15 })
            .constraintSize({ maxWidth: '96%' })
        }
      }.width('100%').justifyContent(line.mine ? FlexAlign.End : FlexAlign.Start)
    }
  }

  @Builder
  history() {
    List({ space: 14, scroller: this.scroller }) {
      if (!this.lines.length && this.ready && !this.busy) {
        ListItem() {
          Column() {
            this.day('今天')
            Text('从一句问候开始，让这段关系慢慢展开。')
              .fontSize(16).lineHeight(24).fontColor(this.ink())
              .constraintSize({ maxWidth: '86%' }).padding({ top: 10, bottom: 10, left: 14, right: 14 })
              .backgroundColor(this.dark ? '#352923' : '#FFFFFF')
              .border({ width: 1, radius: 18, color: this.dark ? '#594C42' : '#EBE3DA' })
          }.width('100%')
        }
      } else {
        ForEach(this.lines, (line: ChatLine, index: number) => {
          ListItem() {
            Column() {
              if (line.date && (index === 0 || this.lines[index - 1].date !== line.date)) {
                this.day(this.dayLabel(line.date))
              }
              this.message(line)
            }.width('100%')
          }
        }, (line: ChatLine) => this.revision + '-' + line.id)
      }
      if (this.busy) {
        ListItem() {
          Row() {
            Text(this.sending ? '正在等待回复…' : '正在同步…').fontSize(14).fontColor(this.ink())
              .backgroundColor(this.dark ? '#352923' : '#FFFAF7')
              .padding({ left: 14, right: 14, top: 8, bottom: 8 }).borderRadius(18)
          }.width('100%').justifyContent(FlexAlign.Center)
        }
      }
    }.layoutWeight(1).width('100%').scrollBar(BarState.Off)
      .padding({ left: 20, right: 20, top: this.editing ? 8 : 32, bottom: 14 })
      .onAreaChange((previous: Area, area: Area) => {
        if (this.editing && Number(area.height) < Number(previous.height)) this.scroller.scrollEdge(Edge.Bottom)
      })
  }

  @Builder
  composer() {
    Row() {
      Image($r('app.media.dm_plus')).width(44).height(44).padding(11)
        .fillColor(this.dark ? '#FFF9F1' : '#49382D').accessibilityText('添加图片')
        .enabled(!this.busy).onClick(() => { this.onAction('plus') })
      Image($r('app.media.dm_mic')).width(44).height(44).padding(11)
        .fillColor(this.dark ? '#FFF9F1' : '#49382D').accessibilityText('切换到语音输入')
        .enabled(!this.busy).onClick(() => { this.onAction('mic') })
      TextArea({ text: this.draft, placeholder: '和' + this.roleName + '说点什么…' })
        .layoutWeight(1).height(44).fontSize(16).lineHeight(24).fontColor(this.ink())
        .backgroundColor(Color.Transparent).placeholderColor(this.dark ? '#CCBEB3' : '#9E908B')
        .padding({ left: 12, right: 8, top: 10, bottom: 10 }).maxLength(2000)
        .accessibilityText('聊天消息').enabled(this.ready && !this.busy)
        .onChange((value: string) => { this.onDraft(value) })
        .onEditChange((open: boolean) => { this.setEditing(open) })
        .onBlur(() => { this.setEditing(false) })
      Stack() {
        Image($r('app.media.dm_send')).width(40).height(40).padding(8)
          .backgroundColor('#B94635').borderRadius(20)
      }.width(44).height(44).accessibilityText('发送').enabled(this.canSend())
        .onClick(() => { if (this.canSend()) this.onSend() })
    }.height(56).padding(5).margin({ left: 16, right: 16, bottom: this.editing ? 6 : 90 })
      .border({ width: 1, color: this.dark ? '#816F66' : '#EDFFFFFF', radius: 28 })
      .backgroundColor(this.dark ? '#F2352B25' : '#F2FFF5E8')
  }

  build() {
    Stack() {
      Image(this.art).width('100%').height('100%').objectFit(ImageFit.Cover)
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
        .accessibilityLevel('no')
      Column() {
        this.header()
        this.history()
        this.composer()
      }.width('100%').height('100%')
    }.width('100%').height('100%').backgroundColor('#44372F')
  }
}
