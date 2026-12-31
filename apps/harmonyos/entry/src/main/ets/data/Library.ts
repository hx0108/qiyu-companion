import type { Transport } from './PrivateApi'

export interface LibraryRow {
  title: string
  detail: string
  book?: BookInfo
  records?: MemoryInfo[]
  archive?: ArchiveInfo
}

export interface BookInfo {
  id: string
  genre: string
  duration: string
  endings: string
  partner: string
  mood: string
  identities: string
  live?: boolean
  expires: string
  notice: string
  accepted: boolean
}

export interface MemoryInfo {
  label: string
  source: string
  created: string
  expires: string
  summary?: string
}

export interface ArchiveInfo {
  card: boolean
  journals: number
  stage: number
  state: string
  expires: string
}

interface Book {
  title: string
  description: string
  content_id: string
  content_version: number
  player_roles: string[]
}

interface Run {
  character_id: string
  content_id: string
  domain: string
  stage: number
  total: number
  expires_at: string
  state: string
  reuse_blocked: boolean
  card: boolean
  journal_count: number
}

interface MemoryScope {
  scope_version: string
  control_revision: number
  read_paused: boolean
}

interface MemoryAsset {
  character_id: string
  asset_id: string
  state: string
  usage_state: string
  source_status: string
  control_revision: number
  category: string
  type: string
  value?: { semantic_domain?: string }
  deleted_at?: string
  revoked_at?: string
  source_invalidated?: boolean
  text?: string | null
  valid_from?: string
  valid_until?: string
  fact_conflict?: string
  created_at?: string
  origin?: string
  display_text?: string
}

interface LibraryResponse {
  catalog?: Book[]
  runs?: Run[]
  decision?: string
  text_enabled?: boolean
  revision?: number
  live?: boolean
  notice?: string
  notice_version?: string
  expires_at?: string
  assets?: MemoryAsset[]
  memory_preference?: MemoryScope
  upgrade_required?: boolean
}

function invalid(): Error {
  return new Error('数据格式已变化，请刷新后重试。')
}

function shortDate(stamp?: string): string {
  if (!stamp || !Number.isFinite(Date.parse(stamp))) return ''
  const d = new Date(stamp)
  return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate()
}

function consent(data: LibraryResponse): boolean {
  return data.decision === 'ACCEPT' && data.text_enabled === true &&
    data.notice_version === 'CN-STORY-PUBLIC-1' && Number.isSafeInteger(data.revision)
}

// Same editorial metadata as apps/web/story-ui.js. The server determines availability.
const stories: Record<string, string[]> = {
  ticket: ['都市奇幻', '10–15', '4', '同来避雨的读者', '奇遇、未寄出的心事'],
  island: ['合作悬疑', '12–18', '3', '同行调查者', '海岛夜景、轻悬疑'],
  photo: ['平行人生', '8–12', '2', '初次见面的陌生人', '初识、共同创作']
}

function publicBook(item: Book, data: LibraryResponse): BookInfo {
  const id = item.content_version === 1 && ['ticket','island','photo'].includes(item.content_id)
    ? item.content_id : ''
  const meta = stories[id] || []
  return { id, genre:meta[0] || '', duration:meta[1] ? meta[1] + ' 分钟' : '',
    endings:meta[2] ? meta[2] + ' 个结局' : '', partner:meta[3] || '', mood:meta[4] || '',
    identities:Array.isArray(item.player_roles) ? item.player_roles.filter(r => typeof r === 'string').join(' / ') : '',
    live:data.live, expires:shortDate(data.expires_at), accepted:consent(data),
    notice:typeof data.notice === 'string' ? data.notice : '' }
}

const labels: Record<string, string> = {
  Q1:'称呼与所在城市', Q2:'兴趣与偏好', Q3:'近期事项', Q4:'相处方式',
  Q5:'共同经历', Q6:'阶段目标', Q7:'接续约定', Q8:'回应反馈'
}

function memoryInfo(row: MemoryAsset, reveal: boolean): MemoryInfo {
  const label = /^Q[1-8]$/.test(row.category) ? labels[row.category] : '历史回忆'
  const source = row.origin === 'AUTOMATIC' ? '自动记住' : row.origin === 'USER_CONFIRMED' ? '由你保存' : '历史记录'
  const info: MemoryInfo = { label, source, created:shortDate(row.created_at), expires:shortDate(row.valid_until) }
  if (reveal && typeof row.display_text === 'string') info.summary = row.display_text.trim()
  return info
}

function visible(row: MemoryAsset, characterId: string, revision: number, now: number): boolean {
  return Boolean(row && typeof row.asset_id === 'string' && row.asset_id &&
    row.character_id === characterId && row.control_revision === revision &&
    row.state === 'ACTIVE' && row.usage_state === 'ACTIVE' && row.source_status === 'AVAILABLE' &&
    !row.deleted_at && !row.revoked_at && !row.source_invalidated && row.text !== null &&
    row.fact_conflict !== 'OPEN' &&
    (!row.valid_from || Date.parse(row.valid_from) <= now) &&
    (!row.valid_until || Date.parse(row.valid_until) > now))
}

export class Library {
  private readonly net: Transport
  private readonly detailed: boolean

  constructor(net: Transport, detailed: boolean = false) {
    this.net = net
    this.detailed = detailed
  }

  private async read(path: string, token: string, characterId: string): Promise<LibraryResponse> {
    if (!token.trim() || !characterId.trim()) throw new Error('请先登录并选择角色。')
    const url = path + '?character_id=' + encodeURIComponent(characterId)
    const raw = await this.net.request('GET', url, token, '', '')
    try {
      const response = JSON.parse(raw) as LibraryResponse
      if (!response || typeof response !== 'object') throw invalid()
      return response
    } catch {
      // A parser error can include parts of the original private response.
      throw invalid()
    }
  }

  async stories(token: string, characterId: string): Promise<LibraryRow[]> {
    // The catalog is public to this role before consent. Never load runs or drafts here.
    const response = await this.read('/story-runs/catalog', token, characterId)
    if (!Array.isArray(response.catalog)) throw invalid()
    return response.catalog.map((book: Book): LibraryRow => {
      if (!book || typeof book.title !== 'string' || !book.title.trim() ||
        typeof book.description !== 'string') throw invalid()
      const row: LibraryRow = { title: book.title, detail: book.description }
      if (this.detailed) row.book = publicBook(book, response)
      return row
    })
  }

  async archive(token: string, characterId: string): Promise<LibraryRow[]> {
    const before = await this.read('/story-runs/catalog', token, characterId)
    if (!consent(before)) throw new Error('请先在网页版核对剧场授权。')
    if (!Array.isArray(before.catalog)) throw invalid()
    const data = await this.read('/story-runs', token, characterId)
    if (!Array.isArray(data.runs)) throw invalid()
    const after = await this.read('/story-runs/catalog', token, characterId)
    if (!consent(after) || after.revision !== before.revision) throw new Error('剧场授权已变化，请重新查看。')
    if (!Array.isArray(after.catalog)) throw invalid()
    const rows: LibraryRow[] = []
    const states: Record<string, string> = { ACTIVE:'演绎中', PAUSED:'已暂停', COMPLETED:'已完结', CANCELLED:'已结束' }
    for (const run of data.runs) {
      if (!run || run.character_id !== characterId || run.domain !== 'FICTION' || run.reuse_blocked !== false ||
        !['ACTIVE','PAUSED','COMPLETED','CANCELLED'].includes(run.state) || !(Date.parse(run.expires_at) > Date.now()) ||
        !Number.isSafeInteger(run.stage) || !Number.isSafeInteger(run.total) || run.stage < 1 || run.stage > run.total ||
        !Number.isSafeInteger(run.journal_count) || run.journal_count < 0) continue
      const book = after.catalog.find(b => b && b.content_id === run.content_id)
      if (!book || typeof book.title !== 'string') continue
      const info = publicBook(book, after)
      if (!info.id) continue
      rows.push({ title: book.title, detail: book.description, book:info,
        archive:{ card:run.card === true, journals:run.journal_count, state:states[run.state],
          stage:run.stage, expires:shortDate(run.expires_at) } })
    }
    return rows
  }

  async memories(token: string, characterId: string): Promise<LibraryRow[]> {
    return this.readMemories(token, characterId, false)
  }

  async displayedMemories(token: string, characterId: string): Promise<LibraryRow[]> {
    return this.readMemories(token, characterId, true)
  }

  private async readMemories(token: string, characterId: string, reveal: boolean): Promise<LibraryRow[]> {
    const response = await this.read('/relationship-assets', token, characterId)
    const scope = response.memory_preference
    if (response.upgrade_required || scope?.scope_version !== 'v4.1' ||
      typeof scope.read_paused !== 'boolean' || !Number.isSafeInteger(scope.control_revision)) {
      throw new Error('暂时无法核对回忆范围，请在网页版查看。')
    }
    if (!Array.isArray(response.assets)) throw invalid()
    if (scope.read_paused) return []

    // Match the Web grouping without retaining source text, evidence or record IDs.
    const groups: MemoryInfo[][] = [[], [], []]
    const now = Date.now()
    for (const row of response.assets) {
      if (!visible(row, characterId, scope.control_revision, now)) continue
      const index = row.category === 'Q5' || row.value?.semantic_domain === 'FICTIONAL_SHARED' ? 2 :
        ['Q3', 'Q6', 'Q7'].includes(row.category) ||
        ['commitment', 'anniversary', 'life_event'].includes(row.type) ? 1 : 0
      groups[index].push(memoryInfo(row, reveal))
    }
    const titles = ['关于你', '最近的事', '我们的故事']
    const rows: LibraryRow[] = []
    for (let i = 0; i < groups.length; i++) {
      if (groups[i].length === 0) continue
      const row: LibraryRow = { title: titles[i], detail: groups[i].length + ' 条回忆' }
      if (this.detailed) row.records = groups[i]
      rows.push(row)
    }
    return rows
  }
}
