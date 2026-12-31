// The domestic email landing screen follows deploy/email-pilot/index.html.
// Only the presentation of the form lives here. The parent owns the challenge.
@Component
export struct Welcome {
  @Prop email: string = ''
  @Prop code: string = ''
  @Prop issued: boolean = false
  @Prop busy: boolean = false
  @Prop errorText: string = ''
  onEmail: (value: string) => void = () => {}
  onCode: (value: string) => void = () => {}
  onSubmit: () => void = () => {}
  onReset: () => void = () => {}
  onWeb: () => void = () => {}

  @State showLogin: boolean = false
  @State screenHeight: number = 760

  private canSubmit(): boolean {
    return !this.busy && (this.issued ? this.code.length === 6 : this.email.trim().length > 0)
  }

  @Builder
  loginSheet() {
    Scroll() {
      Column() {
        Row() {
          Text(this.issued ? '输入验证码' : '邮箱登录')
            .layoutWeight(1).fontSize(26).fontWeight(FontWeight.Bold).fontColor('#32231E')
          Button('×', { type: ButtonType.Circle }).width(44).height(44)
            .fontSize(26).fontWeight(FontWeight.Normal).fontColor('#6A594D')
            .backgroundColor(Color.Transparent).accessibilityText('关闭登录')
            .onClick(() => { this.showLogin = false })
        }.width('100%')
        Text(this.issued ? '验证码已发送至 ' + this.email : '首次登录将自动创建栖语账号。')
          .width('100%').fontSize(14).lineHeight(22).fontColor('#71635B')
          .margin({ top: 4, bottom: 23 })
        Text(this.issued ? '验证码' : '邮箱地址').width('100%').fontSize(14)
          .fontWeight(FontWeight.Medium).fontColor('#32231E')
        if (this.issued) {
          TextInput({ placeholder: '输入 6 位验证码', text: this.code })
            .type(InputType.NUMBER_PASSWORD).maxLength(6).enterKeyType(EnterKeyType.Done)
            .width('100%').height(54).fontSize(16).fontColor('#30221B').backgroundColor(Color.White)
            .border({ color: '#DAC9BC', width: 1, radius: 14 }).padding({ left: 15, right: 15 })
            .margin({ top: 8 }).enabled(!this.busy).onChange((value: string) => { this.onCode(value) })
            .onSubmit(() => { if (this.canSubmit()) this.onSubmit() })
        } else {
          TextInput({ placeholder: '请输入邮箱地址', text: this.email })
            .type(InputType.Email).enterKeyType(EnterKeyType.Done)
            .width('100%').height(54).fontSize(16).fontColor('#30221B').backgroundColor(Color.White)
            .border({ color: '#DAC9BC', width: 1, radius: 14 }).padding({ left: 15, right: 15 })
            .margin({ top: 8 }).enabled(!this.busy).onChange((value: string) => { this.onEmail(value) })
            .onSubmit(() => { if (this.canSubmit()) this.onSubmit() })
        }
        if (this.errorText.length > 0) {
          Text(this.errorText).width('100%').fontSize(14).lineHeight(21)
            .fontColor('#8C321E').margin({ top: 12 })
        }
        Button(this.busy ? '请稍候…' : this.issued ? '验证并登录' : '获取验证码')
          .width('100%').height(56).borderRadius(22).margin({ top: 17 })
          .fontSize(16).fontColor(Color.White).fontWeight(FontWeight.Medium)
          .backgroundColor('#A94F34').enabled(this.canSubmit()).onClick(() => { this.onSubmit() })
        if (this.issued) {
          Button('修改邮箱或重新获取').width('100%').height(44).fontSize(15)
            .backgroundColor(Color.Transparent).fontColor('#85452E').enabled(!this.busy)
            .onClick(() => { this.onReset() })
        }
        Button('首次使用请到网页版确认年龄、创建角色 ›')
          .width('100%').height(44).fontSize(13).padding({ left: 0, right: 0 })
          .backgroundColor(Color.Transparent).fontColor('#85452E').enabled(!this.busy)
          .onClick(() => { this.onWeb() })
      }.width('100%').padding({ left: 28, right: 28, top: 18, bottom: 18 })
    }.width('100%').scrollBar(BarState.Off)
  }

  build() {
    Stack() {
      Image($r('app.media.sunlit')).objectFit(ImageFit.Cover).width('100%').height('100%')
        .accessibilityLevel('no')
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
      Column() {
        Text('栖语').fontSize(this.screenHeight < 580 ? 24 : 32).letterSpacing(-1.5)
          .fontWeight(FontWeight.Medium).fontColor('#FFFAF5')
        Text('有些话，\n总有人愿意听。').fontFamily('serif').fontWeight(FontWeight.Normal)
          .fontSize(this.screenHeight < 580 ? 25 : 32).fontColor('#FFFAF5')
          .letterSpacing(1.4).lineHeight(this.screenHeight < 580 ? 37 : 48)
          .margin({ top: this.screenHeight < 580 ? 4 : 19 })
        Blank()
        Text('把平凡的日常，慢慢说给他听。').width('100%').textAlign(TextAlign.Center)
          .fontSize(15).fontColor('#FFFAF5').letterSpacing(0.5)
          .textShadow({ radius: 6, color: '#D4321606', offsetY: 1 })
          .margin({ bottom: this.screenHeight < 580 ? 10 : 22 })
        Button('开始我们的故事')
          .width('100%').height(this.screenHeight < 580 ? 47 : 56).borderRadius(22)
          .fontColor('#9C482E').backgroundColor('#FFFAF7').fontSize(16).fontWeight(FontWeight.Medium)
          .onClick(() => { this.showLogin = true })
          .bindSheet($$this.showLogin, this.loginSheet(), {
            height: SheetSize.FIT_CONTENT, showClose: false, dragBar: false,
            backgroundColor: '#FFFAF6', maskColor: '#4F21150B'
          })
      }.width('100%').height('100%').alignItems(HorizontalAlign.Start)
        .padding({ left: '8%', right: '8%', top: this.screenHeight * 0.06, bottom: this.screenHeight * 0.08 })
        .linearGradient({ direction: GradientDirection.Bottom,
          colors: [['#1254270A', 0], ['#0054270A', 0.35], ['#0039200D', 0.64], ['#2639200D', 1]] })
    }.width('100%').height('100%').backgroundColor('#AC5931')
      .onAreaChange((oldArea: Area, area: Area) => { this.screenHeight = Number(area.height) })
  }
}
