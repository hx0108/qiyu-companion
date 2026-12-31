import { util } from '@kit.ArkTS'
import { common, Want } from '@kit.AbilityKit'
import { PrivateApi, Role, ChatLine, RoleProfile, emptyProfile } from '../data/PrivateApi'
import { HarmonyTransport } from '../data/HarmonyTransport'
import { Library, LibraryRow } from '../data/Library'
import { SendGate, origin } from '../data/Device'
import { Welcome } from './Welcome'
import { Moment } from './Moment'
import { Profile } from './Profile'
import { Collections } from './Collections'
import { Companion } from './Companion'
import { readAppearance, saveAppearance } from './Appearance'

const HONEY: string = '#F5E5D9'
const CLAY: string = '#BC4834'
const WHITE: string = '#FFFFFB'
const SECTIONS: string[] = ['此刻', '陪伴', '剧场', '回忆', '我的']

function portrait(art: string): Resource {
  switch (art) {
    case 'female-01': return $r('app.media.album_female_01')
    case 'female-02': return $r('app.media.album_female_02')
    case 'female-03': return $r('app.media.album_female_03')
    case 'male-01': return $r('app.media.album_male_01')
    case 'male-02': return $r('app.media.album_male_02')
    case 'male-03': return $r('app.media.album_male_03')
    default: return $r('app.media.album_original')
  }
}

@Entry
@Component
struct Personal {
  private net: HarmonyTransport = new HarmonyTransport()
  private api: PrivateApi = new PrivateApi(this.net)
  private library: Library = new Library(this.net, true)
  private gate: SendGate = new SendGate()
  private scroller: Scroller = new Scroller()
  private icons: Resource[] = [$r('app.media.nav_home'), $r('app.media.nav_chat'),
    $r('app.media.nav_story'), $r('app.media.nav_memory'), $r('app.media.nav_profile')]

  private active: Resource[] = [$r('app.media.active_nav_home'), $r('app.media.active_nav_chat'),
    $r('app.media.active_nav_story'), $r('app.media.active_nav_memory'), $r('app.media.active_nav_profile')]

  @State details: RoleProfile = emptyProfile()
  @State panel: string = ''
  @State dark: boolean = false
  @State hideEnabled: boolean = true
  @State typing: boolean = false
  @State email: string = ''
  @State code: string = ''
  @State issued: boolean = false
  @State loggedIn: boolean = false
  @State busy: boolean = false
  @State covered: boolean = false
  @State verifying: boolean = false
  @State tab: number = 0
  @State errorText: string = ''
  @State roles: Role[] = []
  @State roleIndex: number = 0
  @State lines: ChatLine[] = []
  @State rows: LibraryRow[] = []
  @State draft: string = ''
  @State ready: boolean = false
  @State sending: boolean = false
  @State prompt: string = ''
  @State revoking: boolean = false

  aboutToAppear(): void {
    try {
      const prefs = readAppearance(this.getUIContext().getHostContext() as common.UIAbilityContext)
      this.dark = (prefs & 1) !== 0
      this.hideEnabled = (prefs & 2) !== 0
    } catch {
      this.errorText = '外观偏好读取失败，已使用默认外观。'
    }
  }

  private closeDetails(): void {
    this.panel = ''
    this.typing = false
    this.details = emptyProfile()
  }

  private clearView(): void {
    this.closeDetails()
    this.roles = []
    this.roleIndex = 0
    this.lines = []
    this.rows = []
    this.tab = 0
    this.draft = ''
    this.email = ''
    this.code = ''
    this.prompt = ''
    this.issued = false
    this.revoking = false
    this.ready = false
    this.covered = false
    this.loggedIn = false
  }

  private async run(work: () => Promise<void>): Promise<void> {
    const id = this.gate.start()
    if (id === 0) return
    this.errorText = ''
    this.busy = true
    try {
      await work()
    } catch (e) {
      if (this.gate.owns(id)) {
        if (this.loggedIn && !this.api.isLoggedIn()) this.clearView()
        this.errorText = (e as Error).message || '操作未完成，请刷新核对。'
      }
    } finally {
      if (this.gate.finish(id)) {
        this.busy = false
        this.sending = false
        if (this.covered) {
          this.lines = []
          this.rows = []
          this.ready = false
        }
      }
    }
  }

  private async account(): Promise<void> {
    if (this.busy) return
    await this.run(async () => {
      if (!this.issued) {
        await this.api.challenge(this.email)
        this.issued = true
        return
      }
      await this.api.login(this.email, this.code)
      this.email = ''
      this.code = ''
      this.loggedIn = true
      await this.openHome()
    })
  }

  private async openHome(): Promise<void> {
    const previous = this.roles.length ? this.roles[this.roleIndex].id : ''
    this.verifying = true
    this.ready = false
    this.lines = []
    this.rows = []
    try {
      const roles = await this.api.roles()
      const active = roles.findIndex((role: Role) => role.id === previous)
      if (active < 0) this.draft = ''
      this.roles = roles
      this.roleIndex = Math.max(active, 0)
      await this.readCurrent()
    } catch (e) {
      if (!this.ready) this.forgetRole()
      throw new Error((e as Error).message || '暂时无法读取角色。')
    } finally {
      this.verifying = false
    }
  }

  private forgetRole(): void {
    this.closeDetails()
    this.roles = []
    this.roleIndex = 0
    this.draft = ''
    this.lines = []
    this.rows = []
    this.ready = false
    this.tab = 0
  }

  private async readCurrent(): Promise<void> {
    const role = this.roles[this.roleIndex]
    this.ready = false
    this.lines = []
    this.rows = []
    let history: ChatLine[]
    try {
      history = await this.api.history(role)
    } catch (e) {
      this.forgetRole()
      throw new Error((e as Error).message || '暂时无法读取对话。')
    }
    if (this.covered) return
    this.roles = this.roles.slice()
    this.details = this.api.profile()
    this.lines = history
    this.ready = true
    if (this.tab === 1) this.bottom()
    if (this.tab === 2 || this.tab === 3) {
      const token = this.api.sessionToken()
      try {
        this.rows = this.tab === 2 ? await this.library.stories(token, role.id) :
          await this.library.memories(token, role.id)
      } catch (e) {
        if ((e as Error).message === '请重新登录栖语。') {
          this.clearView()
          await this.api.logout()
        }
        throw new Error((e as Error).message || '暂时无法加载，请刷新。')
      }
    }
  }

  private bottom(): void {
    setTimeout(() => {
      if (!this.covered && this.tab === 1 && this.loggedIn) this.scroller.scrollEdge(Edge.Bottom)
    }, 50)
  }

  private changeTab(index: number): void {
    if (this.busy || this.covered) return
    this.panel = ''
    this.typing = false
    this.tab = index
    this.errorText = ''
    this.rows = []
    if ((index === 4 || index === 0) && this.ready) return
    this.run(async () => { await this.readCurrent() })
  }

  private select(index: number): void {
    if (this.busy || this.covered) return
    if (index < 0 || index >= this.roles.length) return
    if (this.roleIndex !== index) this.draft = ''
    this.closeDetails()
    this.roleIndex = index
    this.run(async () => { await this.readCurrent() })
  }

  private send(): void {
    if (!this.ready || this.sending || this.busy || this.covered || !this.draft.trim()) return
    const notice = this.api.notice()
    if (notice && this.prompt !== notice) {
      this.typing = false
      this.prompt = notice
      return
    }
    this.prompt = ''
    const role = this.roles[this.roleIndex]
    const content = this.draft
    this.run(async () => {
      this.sending = true
      this.ready = false
      this.lines = await this.api.send(role, content, util.generateRandomUUID(true), notice)
      if (this.covered) {
        this.lines = []
        this.draft = ''
        return
      }
      this.details = this.api.profile()
      this.draft = ''
      this.ready = true
      this.bottom()
    })
  }

  private hide(): void {
    this.closeDetails()
    this.covered = true
    this.prompt = ''
    this.revoking = false
    this.ready = false
    this.lines = []
    this.rows = []
  }

  onPageHide(): void {
    if (this.loggedIn || (this.issued && this.busy)) this.hide()
  }

  aboutToDisappear(): void {
    this.gate.invalidate()
    this.clearView()
  }

  onBackPress(): boolean {
    if (this.covered) return false
    if (this.panel) {
      this.panel = ''
      return true
    }
    if (this.prompt || this.revoking) {
      this.prompt = ''
      this.revoking = false
      return true
    }
    if (this.loggedIn && this.tab !== 0 && !this.busy) {
      this.changeTab(0)
      return true
    }
    return false
  }

  private exitAccount(): void {
    if (this.busy) return
    this.run(async () => {
      this.clearView()
      await this.api.logout()
    })
  }

  private async web(): Promise<void> {
    const want: Want = { action: 'ohos.want.action.viewData', entities: ['entity.system.browsable'],
      uri: origin + '/api/email-pilot/' }
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext
      await context.startAbility(want)
    } catch {
      this.errorText = '请用浏览器打开 qiyu.qualisense.top'
    }
  }

  private action(key: string): void {
    if (this.covered || this.busy || !this.loggedIn || !this.roles.length) return
    this.panel = ''
    if (key === 'dark' || key === 'hide-toggle') {
      this.run(async () => {
        const dark = key === 'dark' ? !this.dark : this.dark
        const enabled = key === 'hide-toggle' ? !this.hideEnabled : this.hideEnabled
        try {
          await saveAppearance(this.getUIContext().getHostContext() as common.UIAbilityContext, dark, enabled)
          this.dark = dark
          this.hideEnabled = enabled
        } catch {
          throw new Error('保存外观设置失败，请重试。')
        }
      })
    } else if (key === 'food' || key === 'outing' || key === 'chat') {
      if (!this.draft && key !== 'chat') {
        this.draft = key === 'food' ? '一起看看吃点什么吧。' : '帮我想想周边半日游。'
      }
      this.changeTab(1)
    } else if (key === 'web') {
      this.web()
    } else if (key === 'refresh') {
      this.run(async () => { await this.openHome() })
    } else if (key === 'revoke') {
      this.revoking = true
    } else {
      this.panel = key
    }
  }

  private title(): string {
    switch (this.panel) {
      case 'role': return '角色档案'
      case 'roles': return '选择出演角色'
      case 'menu': return '陪伴选项'
      case 'plus': return '一起互动'
      case 'mic': return '语音输入'
      case 'privacy': return '剧情与隐私'
      case 'account': return '我的账号'
      case 'logout': return '退出登录？'
      case 'versions': return '人格版本'
      case 'plans': return '陪伴计划'
      case 'proactive': return '主动消息与静默时间'
      case 'subscription': return '试用与可用能力'
      case 'data': return '数据与隐私'
      case 'safety': return '帮助与反馈'
      case 'start-call': return '语音陪伴'
      case 'share-moment': return '分享瞬间'
      case 'room-list': return '多人聊天'
      case 'open-notifications': return '通知'
      case 'open-activities': return '游戏'
      case 'references': return '本轮参考的回忆'
      case 'praise': return '这句回应很好'
      case 'feedback': return '反馈本次回复'
      case 'world': return '查看当前情境'
      case 'image': return '发送图片'
      default: return '栖语'
    }
  }

  private async extraRows(reveal: boolean): Promise<LibraryRow[]> {
    if (this.covered || this.busy || !this.ready || !this.roles.length ||
      (reveal ? this.tab !== 3 : this.tab !== 2 && this.tab !== 3)) throw new Error('请稍后再试。')
    const role = this.roles[this.roleIndex]
    const token = this.api.sessionToken()
    try {
      const result = reveal ? await this.library.displayedMemories(token, role.id) :
        await this.library.archive(token, role.id)
      if (!this.covered && this.ready && this.roles[this.roleIndex]?.id === role.id &&
        this.api.sessionToken() === token) return result
      return []
    } catch (e) {
      if ((e as Error).message === '请重新登录栖语。' && this.loggedIn && this.api.sessionToken() === token) {
        this.clearView()
        this.errorText = '请重新登录栖语。'
        await this.api.logout()
      }
      throw new Error((e as Error).message || '读取失败，请稍后重试。')
    }
  }

  private ink(): string { return this.dark ? '#F8EDE4' : '#312521' }
  private accent(): string { return this.dark ? '#FFAC94' : CLAY }
  private paper(): string { return this.dark ? '#251F1E' : '#FAF6EF' }
  private card(): string { return this.dark ? '#39302C' : '#FFFAF6' }

  @Builder
  navigation() {
    Row() {
      ForEach(SECTIONS, (name: string, index: number) => {
        Column({ space: 3 }) {
          Image(this.tab === index ? this.active[index] : this.icons[index]).width(28).height(28)
            .objectFit(ImageFit.Contain).opacity(this.tab === index ? 1 : 0.85)
          Text(name).fontSize(12).fontColor(this.tab === index ? CLAY : '#756C65')
            .fontWeight(this.tab === index ? FontWeight.Medium : FontWeight.Normal)
        }.layoutWeight(1).height(52).borderRadius(26).justifyContent(FlexAlign.Center)
          .backgroundColor(this.tab === index ? '#F7E7E3' : Color.Transparent)
          .accessibilityText(this.tab === index ? name + '，已选中' : name)
          .enabled(!this.busy).onClick(() => { this.changeTab(index) })
      })
    }.width('92%').height(62).backgroundColor(this.dark ? '#EEE8E2' : '#FAFFFCF9').borderRadius(32)
      .padding({ left: 8, right: 8 }).margin({ bottom: 14 })
      .shadow({ color: '#1B3E2B23', radius: 15, offsetY: 2 })
  }

  @Builder
  line(label: string, value: string) {
    if (value) {
      Column({ space: 5 }) {
        Text(label).fontSize(13).fontColor(this.accent()).width('100%')
        Text(value).fontSize(16).lineHeight(25).fontColor(this.ink()).width('100%')
      }.width('100%').padding({ top: 11, bottom: 11 })
    }
  }

  @Builder
  option(label: string, key: string) {
    Row() {
      Text(label).fontSize(16).fontColor(this.ink()).layoutWeight(1)
      Text('›').fontSize(23).fontColor(this.ink()).opacity(0.6)
    }.width('100%').height(54).border({ width: { bottom: 0.5 }, color: '#35786A60' })
      .enabled(!this.busy).onClick(() => { this.action(key) })
  }

  @Builder
  menuItems() {
    if (this.panel === 'menu') {
      if (this.details.canCall) {
        this.option('语音陪伴', 'start-call')
      }
      this.option('当前陪伴', 'role')
      this.option('本轮参考的回忆', 'references')
      this.option('这句回应很好', 'praise')
      this.option('反馈本次回复', 'feedback')
      this.option('查看当前情境', 'world')
      this.option('主动关心与提醒', 'proactive')
      this.option('选择出演角色', 'roles')
      this.option('刷新对话', 'refresh')
    } else if (this.panel === 'plus') {
      this.option('发送图片', 'image')
      this.option('分享瞬间', 'share-moment')
      this.option('游戏', 'open-activities')
      this.option('多人聊天', 'room-list')
    } else if (this.panel === 'roles') {
      ForEach(this.roles, (role: Role, index: number) => {
        Row({ space: 14 }) {
          Image(portrait(role.art)).width(48).height(48).borderRadius(24).objectFit(ImageFit.Cover)
          Text(role.name).layoutWeight(1).fontSize(17).fontColor(this.ink())
          if (index === this.roleIndex) {
            Text('当前陪伴角色').fontSize(13).fontColor(this.accent())
          }
        }.height(72).width('100%').onClick(() => { this.select(index) })
      }, (role: Role) => role.id)
      this.option('在网页版管理角色', 'web')
    } else if (this.panel === 'role') {
      Row({ space: 14 }) {
        Image(portrait(this.roles[this.roleIndex].art)).width(60).height(60).borderRadius(30)
          .objectFit(ImageFit.Cover)
        Text(this.roles[this.roleIndex].name).fontSize(21).fontWeight(FontWeight.Medium)
          .fontColor(this.ink()).layoutWeight(1)
      }.width('100%').margin({ bottom: 10 })
      this.line('关系', this.details.relationship)
      this.line('职业', this.details.occupation)
      this.line('年龄设定', this.details.age)
      this.line('性格', this.details.personality)
      this.line('表达方式', this.details.expression)
      this.line('世界观', this.details.worldview)
      this.line('相处边界', this.details.boundaries)
      this.option('选择出演角色', 'roles')
      this.option('人格版本', 'versions')
      this.option('在网页版编辑档案', 'web')
    } else if (this.panel === 'logout') {
      Text('退出后，需要重新验证邮箱。').fontColor(this.ink()).width('100%').margin({ bottom: 20 })
      Button('退出登录').height(48).width('100%').fontColor(WHITE).backgroundColor(CLAY)
        .onClick(() => { this.exitAccount() })
    } else if (this.panel === 'account') {
      this.line('邮箱登录', '仅在本次运行期间保持登录。')
      this.option('数据与隐私', 'data')
      this.option('退出登录', 'logout')
    } else {
      if (this.panel === 'data' && this.ready && this.api.notice().length > 0) {
        this.option('撤回待发送授权', 'revoke')
      }
      if (this.panel === 'privacy') {
        this.line('剧情与私聊', '虚构剧情只在当前故事里生效，不会带入私聊或日常记忆。')
      } else if (this.panel === 'versions' && this.details.personaVersion > 0) {
        this.line('当前人格版本', 'V' + this.details.personaVersion)
      } else if (this.panel === 'open-notifications') {
        this.line('未读通知', this.details.unreadCount.toString())
      }
      Text('「' + this.title() + '」目前在栖语网页版使用，需在浏览器中单独登录。')
        .width('100%').fontSize(15).fontColor(this.ink()).lineHeight(24).margin({ top: 14, bottom: 20 })
      Button('打开栖语网页版').height(48).width('100%').fontColor(WHITE).backgroundColor(CLAY)
        .onClick(() => { this.action('web') })
    }
  }

  @Builder
  optionsPanel() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column().width('100%').height('100%').backgroundColor('#73221814').onClick(() => { this.panel = '' })
      Column() {
        Row() {
          Text(this.title()).fontSize(21).fontWeight(FontWeight.Bold).fontColor(this.ink()).layoutWeight(1)
          Button('×').fontSize(25).fontColor(this.ink()).backgroundColor(Color.Transparent)
            .width(44).height(44).padding(0).accessibilityText('关闭面板').onClick(() => { this.panel = '' })
        }.width('100%').margin({ bottom: 6 })
        Scroll() {
          Column() {
            this.menuItems()
          }.width('100%')
        }.width('100%').constraintSize({ maxHeight: '73%' }).scrollBar(BarState.Auto)
      }.padding({ left: 24, right: 24, top: 14, bottom: 24 }).width('100%')
        .backgroundColor(this.card()).borderRadius({ topLeft: 26, topRight: 26 })
    }.width('100%').height('100%')
  }

  @Builder
  permission() {
    Scroll() {
      Column({ space: 16 }) {
        Text(this.revoking ? '撤回待发送授权？' : '本次文字对话').fontColor(this.ink()).fontSize(23)
          .fontWeight(FontWeight.Bold).width('100%')
        Text(this.revoking ? '将撤回当前账号在各设备尚未使用的文字发送授权。' : this.prompt)
          .fontSize(16).fontColor(this.ink()).lineHeight(26).width('100%')
        Button(this.revoking ? '确认撤回' : '同意并发送本条').backgroundColor(CLAY)
          .fontColor(WHITE).width('100%').height(48).onClick(() => {
            if (this.revoking) {
              this.revoking = false
              this.run(async () => {
                await this.api.revoke()
                this.errorText = '已撤回待发送授权。'
              })
            } else {
              this.send()
            }
          })
        Button('取消').backgroundColor(HONEY).fontColor(CLAY).width('100%').height(48)
          .onClick(() => { this.revoking = false; this.prompt = '' })
      }.padding(26).width('100%')
    }.height('100%').width('100%').backgroundColor(this.paper())
  }

  @Builder
  pages() {
    if (this.tab === 0) {
      Moment({
        roleName: this.roles[this.roleIndex].name, art: portrait(this.roles[this.roleIndex].art),
        dark: this.dark, busy: this.busy, hideEnabled: this.hideEnabled, hasMessages: this.lines.length > 0,
        greeting: this.details.greeting, canCall: this.details.canCall, unreadCount: this.details.unreadCount,
        onHide: () => { this.hide() }, onChat: () => { this.changeTab(1) },
        onChoose: () => { this.action('roles') }, onWeb: () => { this.web() },
        onShortcut: (key: string) => { this.action(key) }
      })
    } else if (this.tab === 1) {
      Companion({
        roleName: this.roles[this.roleIndex].name, art: portrait(this.roles[this.roleIndex].art),
        dark: this.dark, busy: this.busy, ready: this.ready, sending: this.sending, hideEnabled: this.hideEnabled,
        scroller: this.scroller, lines: this.lines, draft: this.draft,
        onAction: (key: string) => { this.action(key) }, onHide: () => { this.hide() },
        onSend: () => { this.send() }, onDraft: (value: string) => { this.draft = value },
        onKeyboard: (open: boolean) => { this.typing = open; this.bottom() }
      })
    } else if (this.tab === 4) {
      Profile({
        roleName: this.roles[this.roleIndex].name, art: portrait(this.roles[this.roleIndex].art),
        dark: this.dark, hideEnabled: this.hideEnabled, busy: this.busy,
        onAction: (key: string) => { this.action(key) }, onHide: () => { this.hide() }
      })
    } else {
      Column() {
        Collections({
          roleName: this.roles[this.roleIndex].name, art: portrait(this.roles[this.roleIndex].art),
          dark: this.dark, hideEnabled: this.hideEnabled, busy: this.busy, rows: this.rows, tab: this.tab,
          onHide: () => { this.hide() }, onBack: () => { this.changeTab(1) },
          onWeb: () => { this.web() }, onRole: () => { this.action('roles') },
          onRefresh: () => { this.changeTab(this.tab) }, onTheatre: () => { this.changeTab(2) },
          onArchive: (): Promise<LibraryRow[]> => this.extraRows(false),
          onReveal: (): Promise<LibraryRow[]> => this.extraRows(true)
        })
      }.width('100%').height('100%').padding({ bottom: 76 })
    }
  }

  @Builder
  session() {
    if (this.roles.length === 0) {
      Column({ space: 15 }) {
        Text('栖语').fontSize(30).fontColor(this.ink())
        Text(this.errorText || '暂无可使用的陪伴角色。').fontSize(16).lineHeight(24).fontColor(this.ink())
        Button('重新读取角色').width('100%').height(48).backgroundColor(CLAY).enabled(!this.busy)
          .onClick(() => { this.run(async () => { await this.openHome() }) })
        Button('在网页版查看账号和角色').width('100%').height(48).backgroundColor(this.card())
          .fontColor(this.accent()).onClick(() => { this.web() })
        Button('退出登录').fontColor(this.ink()).backgroundColor(Color.Transparent)
          .onClick(() => { this.exitAccount() })
      }.width('100%').height('100%').padding(28).justifyContent(FlexAlign.Center)
    } else {
      Stack({ alignContent: Alignment.Bottom }) {
        this.pages()
        if (!this.typing || this.tab !== 1) {
          this.navigation()
        }
        if (this.busy && this.tab !== 1) {
          LoadingProgress().width(34).height(34).color(this.accent()).margin({ bottom: 94 })
        }
        if (this.errorText) {
          Row() {
            Text(this.errorText).layoutWeight(1).fontSize(14).lineHeight(20).fontColor(this.ink())
            if (!this.ready || this.tab === 2 || this.tab === 3) {
              Button('刷新').padding(6).fontSize(14).fontColor(this.accent()).backgroundColor(Color.Transparent)
                .onClick(() => { this.action('refresh') })
            }
            Button('×').fontSize(22).width(40).padding(0).fontColor(this.ink()).backgroundColor(Color.Transparent)
              .accessibilityText('关闭提示').onClick(() => { this.errorText = '' })
          }.width('92%').padding({ top: 8, left: 14, bottom: 8 }).backgroundColor(this.card())
            .borderRadius(19).margin({ bottom: this.tab === 1 ? (this.typing ? 80 : 150) : 87 })
            .shadow({ color: '#243E2B23', radius: 12 })
        }
        if (this.panel) {
          this.optionsPanel()
        }
      }.width('100%').height('100%')
    }
  }

  build() {
    Column() {
      if (this.covered) {
        Column({ space: 20 }) {
          Image($r('app.media.dm_lock')).width(72).height(72)
          Text('画面已隐藏').fontColor(this.ink()).fontSize(21).fontWeight(FontWeight.Bold)
          Text('仅遮挡画面，无需验证即可查看。').fontSize(14).fontColor(this.ink()).opacity(0.8)
          Button(this.busy ? '同步中…' : '显示画面').backgroundColor(CLAY).fontColor(WHITE)
            .height(50).width('100%').margin({ top: 12 }).enabled(!this.busy).onClick(() => {
              this.covered = false
              if (this.loggedIn) this.run(async () => { await this.openHome() })
            })
        }.width('100%').height('100%').padding(30).justifyContent(FlexAlign.Center)
      } else if (this.verifying) {
        LoadingProgress().width(40).height(40).color(this.accent()).margin({ top: 90 })
      } else if (this.prompt.length > 0 || this.revoking) {
        this.permission()
      } else if (this.loggedIn) {
        this.session()
      } else {
        Welcome({
          email: this.email, code: this.code, issued: this.issued, busy: this.busy, errorText: this.errorText,
          onEmail: (value: string) => { this.email = value }, onCode: (value: string) => { this.code = value },
          onReset: () => { this.issued = false; this.code = ''; this.errorText = '' },
          onSubmit: () => { this.account() }, onWeb: () => { this.web() }
        })
      }
    }.width('100%').height('100%').backgroundColor(this.paper())
  }
}
