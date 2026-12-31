import { LibraryRow, MemoryInfo } from '../data/Library'

const ARCHIVE_TABS: string[] = ['故事存档', '纪念卡', '剧情手记']

@Component
export struct Collections {
  @Prop @Watch('reset') tab: number = 2
  @Prop @Watch('reset') rows: LibraryRow[] = []
  @Prop roleName: string = ''
  @Prop art: Resource = $r('app.media.album_original')
  @Prop dark: boolean = false
  @Prop busy: boolean = false
  @Prop hideEnabled: boolean = true
  onWeb: () => void = () => {}
  onHide: () => void = () => {}
  onBack: () => void = () => {}
  onRole: () => void = () => {}
  onRefresh: () => void = () => {}
  onTheatre: () => void = () => {}
  onArchive: () => Promise<LibraryRow[]> = () => Promise.reject<LibraryRow[]>(new Error('请刷新后重试。'))
  onReveal: () => Promise<LibraryRow[]> = () => Promise.reject<LibraryRow[]>(new Error('请刷新后重试。'))

  @State private mode: string = 'list'
  @State private selected: number = 0
  @State private filter: number = 0
  @State private saved: LibraryRow[] = []
  @State private loading: boolean = false
  @State private issue: string = ''
  @State private findText: string = ''
  @State private expanded: string = ''
  @State private revealed: boolean = false
  @State private visibleRows: LibraryRow[] = []
  private generation: number = 0
  private filterRevision: number = 0
  private timer: number = -1

  private ink(): string { return this.dark ? '#F6EDE5' : '#2E2420' }
  private muted(): string { return this.dark ? '#CBBDB4' : '#796B63' }
  private accent(): string { return this.dark ? '#FFAB91' : '#B84834' }
  private card(): string { return this.dark ? '#352E2A' : '#FFFFFF' }
  private line(): string { return this.dark ? '#52463F' : '#EDE2DA' }

  private reset(): void {
    this.generation++
    if (this.timer !== -1) clearTimeout(this.timer)
    this.timer = -1
    this.revealed = false
    this.visibleRows = []
    this.saved = []
    this.issue = ''
    this.loading = false
    this.mode = 'list'
    this.selected = 0
    this.filter = 0
    this.findText = ''
    this.expanded = ''
  }

  aboutToDisappear(): void {
    this.generation++
    if (this.timer !== -1) clearTimeout(this.timer)
  }

  private async reveal(): Promise<void> {
    if (this.busy || this.loading) return
    const close = this.revealed
    this.reset()
    if (close) return
    const id = this.generation
    this.loading = true
    try {
      const rows = await this.onReveal()
      if (this.generation !== id) return
      this.visibleRows = rows
      this.revealed = true
      this.timer = setTimeout(() => { if (this.generation === id) this.reset() }, 30000)
    } catch (e) {
      if (this.generation === id) this.issue = (e as Error).message
    } finally {
      if (this.generation === id) this.loading = false
    }
  }

  private groups(): LibraryRow[] { return this.revealed ? this.visibleRows : this.rows }

  private async archives(): Promise<void> {
    if (this.busy || this.loading) return
    this.reset()
    this.mode = 'archive'
    this.loading = true
    const id = this.generation
    try {
      const items = await this.onArchive()
      if (this.generation === id) this.saved = items
    } catch (e) {
      if (this.generation === id) this.issue = (e as Error).message
    } finally {
      if (this.generation === id) this.loading = false
    }
  }

  private filtered(): LibraryRow[] {
    return this.saved.filter((row: LibraryRow) => this.filter === 0 ||
      (this.filter === 1 ? row.archive?.card === true : (row.archive?.journals ?? 0) > 0))
  }

  private matches(row: LibraryRow): MemoryInfo[] {
    return (row.records ?? []).filter((item: MemoryInfo) =>
      (row.title + item.label + item.source + item.created + (item.summary ?? '')).includes(this.findText.trim()))
  }

  private stamp(row: LibraryRow): string {
    if (row.book?.live === true) return 'AI 虚构演绎 · 真实模型'
    if (row.book?.live === false) return 'AI 虚构演绎 · 离线体验'
    return 'AI 虚构演绎'
  }

  @Builder
  header(title: string) {
    Row({ space: 8 }) {
      Text('‹').fontSize(30).fontColor(this.ink()).textAlign(TextAlign.Center)
        .height(42).width(42).backgroundColor(this.dark ? '#483931' : '#F9EEE3')
        .border({ radius: 22, width: 1, color: this.dark ? '#634F43' : '#E8C3AE' })
        .accessibilityText('返回').onClick(() => {
          if (this.mode === 'list') this.onBack()
          else this.reset()
        })
      Text(title).fontSize(22).fontColor(this.ink()).fontWeight(FontWeight.Bold).layoutWeight(1)
      if (this.mode === 'list' && this.tab === 2 && this.rows.length > 0) {
        Text('ⓘ').fontColor(this.ink()).fontSize(22).height(44).textAlign(TextAlign.Center)
          .width(36).accessibilityText('体验说明').onClick(() => { this.mode = 'privacy' })
      }
      if (this.hideEnabled) {
        Image($r('app.media.home_hide')).width(40).height(44).padding(10).fillColor(this.ink())
          .accessibilityText('一键隐藏').onClick(() => { this.onHide() })
      }
    }.width('100%').padding({ left: 16, right: 16, top: 8, bottom: 8 })
  }

  @Builder
  player() {
    Row({ space: 8 }) {
      Image(this.art).height(36).width(36).objectFit(ImageFit.Cover).borderRadius(18)
      Text(this.roleName).fontColor(this.ink()).fontSize(15).fontWeight(FontWeight.Medium)
        .constraintSize({ maxWidth: 106 }).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      Text('⌄').fontSize(14).fontColor(this.muted())
    }.height(44).onClick(() => { this.onRole() })
  }

  // The same 1024 x 1536 three-panel artwork as apps/web/story.css.
  @Builder
  cover(row: LibraryRow, h: number, small: boolean) {
    Stack({ alignContent: Alignment.TopStart }) {
      if (row.book?.id) {
        Image($r('app.media.lib_covers')).width(small ? '174%' : '148%').height(h * 3)
          .objectFit(ImageFit.Fill).position({ x: small ? '-54%' : '-31%',
            y: row.book?.id === 'photo' ? -2 * h : row.book?.id === 'island' ? -h : 0 })
      }
      Column().width('100%').height(h).linearGradient({ angle: 180,
        colors: [['#00170B06', 0.20], [small ? '#45170905' : '#D9160904', 1]] })
    }.height(h).width('100%').clip(true).backgroundColor('#654D3E')
  }

  @Builder
  hero(row: LibraryRow, preview: boolean) {
    Stack({ alignContent: Alignment.BottomStart }) {
      this.cover(row, 260, false)
      Row({ space: 6 }) {
        Column({ space: 6 }) {
          Text((row.book?.genre ?? '') + '　·　' + (row.book?.duration ?? '') +
            (preview ? '　·　' + (row.book?.endings ?? '') : ''))
            .fontSize(12).fontColor('#FFF6E8')
          Text(preview ? row.title.replace('·', ' · ') : row.title.split('·')[0])
            .fontSize(preview ? 25 : 28).fontWeight(FontWeight.Bold).fontColor('#FFFDF7')
          if (!preview) {
            Text(row.detail).fontSize(14).lineHeight(19).fontColor('#FFFDF7')
          }
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
        if (!preview) {
          Text('▶').textAlign(TextAlign.Center).fontSize(18).fontColor('#A45033')
            .height(44).width(44).borderRadius(22).backgroundColor('#FFF9EC')
        }
      }.width('100%').padding({ left: 20, bottom: 22, right: 17 })
    }.width('100%').borderRadius(18).clip(true).onClick(() => {
      if (!preview) {
        this.selected = 0
        this.mode = 'preview'
      }
    })
  }

  @Builder
  tile(row: LibraryRow, index: number) {
    Column({ space: 8 }) {
      Stack({ alignContent: Alignment.BottomStart }) {
        this.cover(row, 148, true)
        Text(row.book?.genre ?? '').fontSize(11).fontColor(Color.White).backgroundColor('#99181413')
          .padding({ left: 9, right: 9, top: 5, bottom: 5 }).borderRadius(16).margin(10)
      }.width('100%').clip(true).borderRadius(18)
      Text(row.title).fontSize(15).fontColor(this.ink()).fontWeight(FontWeight.Medium)
      Text((row.book?.duration ?? '') + '　·　' + (row.book?.endings ?? '')).fontSize(12).fontColor(this.muted())
    }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      .onClick(() => { this.selected = index; this.mode = 'preview' })
  }

  @Builder
  theatre() {
    Row() {
      this.player()
      Blank()
      Text('用途与授权').fontSize(14).fontColor(this.muted()).height(44).onClick(() => { this.mode = 'privacy' })
    }.width('100%').margin({ bottom: 12 })
    this.hero(this.rows[0], false)
    Row() {
      Text('更多故事').fontSize(18).fontColor(this.ink()).fontWeight(FontWeight.Medium)
      Blank()
      Text('我的故事  ›').fontSize(14).fontColor(this.accent()).height(48).onClick(() => { this.archives() })
    }.width('100%').margin({ top: 10, bottom: 8 })
    Row({ space: 12 }) {
      ForEach(this.rows.slice(1), (row: LibraryRow, i: number) => {
        this.tile(row, i + 1)
      })
    }.width('100%').alignItems(VerticalAlign.Top)
    Text(this.stamp(this.rows[0])).fontColor(this.muted()).fontSize(13).margin({ top: 20 })
  }

  @Builder
  webAction(label: string) {
    Button(label).width('100%').height(48).backgroundColor('#B84834').fontColor(Color.White)
      .margin({ top: 18 }).onClick(() => { this.onWeb() })
  }

  @Builder
  preview(row: LibraryRow) {
    this.hero(row, true)
    Text(row.detail).fontSize(16).lineHeight(24).fontColor(this.ink()).width('100%').margin({ top: 20 })
    Text(row.book?.mood ?? '').fontSize(14).fontColor(this.muted()).width('100%').margin({ top: 10, bottom: 18 })
    Column({ space: 12 }) {
      Row() {
        Text('共同出演').fontSize(17).fontColor(this.ink())
        Blank()
        this.player()
      }.width('100%')
      Text(this.roleName + '扮演' + (row.book?.partner ?? '')).fontSize(14).fontColor(this.muted())
        .width('100%').textAlign(TextAlign.End)
      Divider().color(this.line())
      Row() {
        Text('你的身份').fontSize(16).fontColor(this.ink())
        Blank()
        Text(row.book?.identities ?? '').fontSize(15).fontColor(this.ink())
      }.width('100%').height(38)
    }.width('100%').padding(16).backgroundColor(this.card()).borderRadius(18)
    Text('AI 虚构演绎，独立存档，不写入日常记忆。').fontSize(14).fontColor(this.muted()).width('100%')
      .margin({ top: 17, bottom: 10 })
    Text(this.stamp(row) + (row.book?.expires ? ' · 新局保存至 ' + row.book?.expires : ''))
      .fontSize(13).fontColor(this.muted()).width('100%')
    this.webAction('去网页版选择演绎方式')
  }

  @Builder
  archiveView() {
    Row({ space: 20 }) {
      ForEach(ARCHIVE_TABS, (label: string, i: number) => {
        Text(label).fontSize(15).fontColor(this.filter === i ? this.accent() : this.muted())
          .height(46).border({ width: { bottom: this.filter === i ? 2 : 0 }, color: this.accent() })
          .onClick(() => { this.filter = i })
      })
    }.width('100%').margin({ bottom: 16 })
    if (this.loading) {
      LoadingProgress().height(34).width(34).color(this.accent())
    } else if (this.issue.length > 0) {
      Text(this.issue).fontSize(15).fontColor(this.muted())
      this.webAction('打开网页版')
    } else if (this.filtered().length === 0) {
      Image($r('app.media.nav_memory')).width(38).height(38).margin({ top: 100 })
      Text('暂时没有' + ARCHIVE_TABS[this.filter]).fontSize(18).fontColor(this.ink()).margin({ top: 16 })
      Text('去选剧').fontSize(15).height(46).fontColor(this.accent()).onClick(() => {
        this.reset()
        if (this.tab === 3) this.onTheatre()
      })
    } else {
      ForEach(this.filtered(), (row: LibraryRow) => {
        Column() {
          this.cover(row, 122, false)
          Column({ space: 9 }) {
            Text(row.title + ' · ' + (row.archive?.state ?? '')).fontSize(17).fontColor(this.ink())
            Text('第 ' + row.archive?.stage + ' 幕 · 手记 ' + row.archive?.journals + ' 篇')
              .fontSize(14).fontColor(this.muted())
            Text(row.archive?.expires + ' 到期').fontSize(13).fontColor(this.muted())
            Text('到网页版回看  ›').fontSize(14).fontColor(this.accent())
          }.alignItems(HorizontalAlign.Start).width('100%').padding(16)
        }.width('100%').clip(true).borderRadius(18).backgroundColor(this.card()).margin({ bottom: 14 })
          .onClick(() => { this.onWeb() })
      })
    }
  }

  @Builder
  memories() {
    Row() {
      Image($r('app.media.nav_memory')).height(24).width(24).margin({ right: 10 })
      Text('平行世界').fontColor(this.ink()).fontSize(17)
      Blank()
      Text('›').fontColor(this.muted()).fontSize(24)
    }.width('100%').padding(16).backgroundColor(this.card()).borderRadius(17)
      .onClick(() => { this.archives() })
    Row() {
      Text('数据与隐私  ›').fontSize(14).fontColor(this.accent()).height(48).onClick(() => { this.onWeb() })
      Blank()
      if (this.rows.length > 0) {
        Text(this.loading ? '读取中…' : this.revealed ? '隐藏摘要' : '查看摘要')
          .fontSize(14).fontColor(this.accent()).height(48).onClick(() => { this.reveal() })
        Blank()
      }
      Text('刷新回忆').fontSize(14).fontColor(this.accent()).height(48).onClick(() => {
        this.reset()
        this.onRefresh()
      })
    }.width('100%')
    if (this.issue.length > 0) {
      Text(this.issue).fontSize(14).fontColor(this.accent()).margin({ bottom: 10 })
    }
    if (this.groups().length > 0) {
      TextInput({ placeholder: this.revealed ? '搜索当前角色的回忆' : '搜索回忆分类、来源或日期', text: this.findText })
        .fontSize(15).fontColor(this.ink()).backgroundColor(this.card()).height(44)
        .onChange((v: string) => { this.filterRevision++; this.findText = v; this.expanded = '' })
      ForEach(this.groups(), (row: LibraryRow) => {
        if (this.matches(row).length > 0) {
          Text(row.title).fontSize(19).fontWeight(FontWeight.Medium).fontColor(this.ink())
            .margin({ top: 22, bottom: 10 }).width('100%')
          ForEach(this.matches(row), (record: MemoryInfo, i: number) => {
            Column({ space: 6 }) {
              Row() {
                Text(record.summary || record.label).fontSize(16).fontColor(this.ink()).layoutWeight(1)
                Blank()
                Text(this.expanded === row.title + i ? '⌃' : '⌄').fontSize(15).fontColor(this.muted())
              }.width('100%')
              Text((record.summary ? record.label + ' · ' : '') + record.source + ' · 可使用')
                .fontColor(this.muted()).fontSize(13)
              if (this.expanded === row.title + i) {
                Divider().color(this.line())
                if (record.created) {
                  Text('记录于 ' + record.created).fontSize(14).fontColor(this.muted())
                }
                if (record.expires) {
                  Text('有效至 ' + record.expires).fontSize(14).fontColor(this.muted())
                }
                Text('来源可用').fontSize(14).fontColor(this.muted())
              }
            }.width('100%').padding(16).backgroundColor(this.card()).borderRadius(16)
              .alignItems(HorizontalAlign.Start).margin({ bottom: 8 }).onClick(() => {
                this.expanded = this.expanded === row.title + i ? '' : row.title + i
              })
          }, (record: MemoryInfo, i: number) => this.generation + '-' + this.filterRevision + '-' + i)
        }
      }, (row: LibraryRow) => this.generation + '-' + this.filterRevision + '-' +
        (this.revealed ? 'shown' : 'hidden') + '-' + row.title)
      if (!this.groups().some((row: LibraryRow) => this.matches(row).length > 0)) {
        Text('没有相符的回忆。').fontSize(15).fontColor(this.muted()).margin({ top: 18 })
      }
    } else if (!this.busy) {
      Text('暂无可展示的回忆').fontSize(15).fontColor(this.muted()).margin(18)
    }
    this.webAction('去网页版管理回忆')
  }

  build() {
    Column() {
      this.header(this.mode === 'preview' ? '故事预览' : this.mode === 'archive' ? '平行世界' :
        this.mode === 'privacy' ? '剧情与隐私' : this.tab === 2 ? '栖语剧场' : '我们的回忆')
      Scroll() {
        Column() {
          if (this.mode === 'archive') {
            this.archiveView()
          } else if (this.tab === 3) {
            this.memories()
          } else if (this.mode === 'preview' && this.selected < this.rows.length) {
            this.preview(this.rows[this.selected])
          } else if (this.mode === 'privacy' && this.rows.length > 0) {
            Text('这里是 AI 虚构剧情。你的话、动作和选择只在这条故事里有效，不会带入私聊或日常记忆。')
              .fontColor(this.ink()).lineHeight(26).width('100%')
            Text(this.rows[0].book?.notice ?? '').fontColor(this.muted()).lineHeight(24)
              .margin({ top: 16 }).width('100%')
            this.webAction('去网页版管理剧场授权')
          } else if (this.rows.length > 0) {
            this.theatre()
          } else if (!this.busy) {
            Text('当前暂无可演绎的剧目。').fontSize(15).fontColor(this.muted()).margin(16)
          }
        }.padding({ left: 20, right: 20, bottom: 20 }).width('100%')
      }.layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Off)
    }.width('100%').height('100%')
  }
}
