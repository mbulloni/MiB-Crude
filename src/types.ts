// Project shapes (mirror of core/project.cjs and core/defaults.cjs).
export type L = Record<string, string>;

/** One test of a fixed filter (data source, report, chart): the record is shown only if all tests are true. */
export interface Cond { field: string; op: string; v?: string; v2?: string }

/** API paging of a REST datasource (see runtime/lib/Rest.php). */
export interface RestPaging { mode: '' | 'page' | 'offset'; pageParam?: string; firstPage?: number; offsetParam?: string; sizeParam?: string; pageSize?: number; totalPath?: string; searchParam?: string; sortParam?: string; dirParam?: string }
export interface Connection { id: string; name: string; driver: 'mysql' | 'pgsql' | 'sqlsrv' | 'oracle' | 'sqlite' | 'rest'; url?: string; auth?: 'none' | 'bearer' | 'basic' | 'header' | 'query'; host?: string; port?: number | string; database?: string; user?: string; schema?: string; file?: string; encrypt?: boolean; sqlAuth?: 'sql' | 'entra' | 'entra-user'; entraMethod?: 'browser' | 'device'; tenant?: string; fabric?: boolean }

export interface Lookup {
  kind: 'table' | 'list'; table?: string; key?: string; display?: string; where?: string; orderBy?: string;
  values?: { value: string; label: L }[]; dependsOn?: { field: string; linkField: string } | null; addNew?: boolean; multiple?: boolean; connection?: string;
}
export interface Upload { storage?: 'folder' | 'database'; maxMb?: number; types?: string; multiple?: boolean; thumbnail?: { width: number; height: number }; resize?: { width: number; height: number } }
export interface EditAs { type: string; lookup?: Lookup; upload?: Upload; rows?: number; step?: string | number; maxLength?: number; placeholder?: L }
export interface ViewAs { type: string; decimals?: number; truncate?: number; fraction?: boolean; code?: string }
export interface Field {
  name: string; dbType: string; type: string; pk: boolean; autoInc: boolean; nullable: boolean; label: L;
  show: Record<string, boolean>; viewAs: ViewAs; editAs: EditAs;
  validation: { required?: boolean; email?: boolean; regex?: string; regexMessage?: L; min?: string | number; max?: string | number; minLength?: number; maxLength?: number; unique?: boolean };
  defaultValue: string; autoUpdate?: { add?: string; edit?: string }; hint: L; filter: boolean; totals: string;
  layout?: Record<string, { span?: number }>;
}
export interface Detail { table: string; masterKeys: string[]; detailKeys: string[]; showIn: string[]; listPreview?: boolean }
export interface ProcParam { name: string; from?: 'value' | 'session' | 'user' | 'get' | 'null'; value?: string; sample?: string; default?: string }

/** Vista unita: two or more project tables, their joins and the chosen columns (see core/joinview.cjs). */
export interface JoinStep { table: string; type: 'inner' | 'left'; from: string; on: { left: string; right: string }[] }
export interface JoinDef { base: string; joins: JoinStep[]; columns: { table: string; name: string; as: string }[] }
/** Shape saved by the first version (two tables only); the designer reads both. */
export interface JoinDefV1 { type: 'inner' | 'left'; left: { table: string }; right: { table: string }; on: { left: string; right: string }[]; columns: { side: 'left' | 'right'; name: string; as: string }[] }

export interface Table {
  name: string; connection: string; source: { type: 'table' | 'sql' | 'rest' | 'proc'; table?: string; sql?: string; join?: JoinDef | JoinDefV1; procedure?: string; params?: ProcParam[]; write?: Partial<Record<'insert' | 'update' | 'delete', { procedure?: string; params?: { name: string; from?: string; value?: string }[] }>>; updateTable?: string; path?: string; dataPath?: string; itemPath?: string; itemDataPath?: string; updateMethod?: string; paging?: RestPaging; filterMode?: '' | 'equals' | 'json-server' | 'strapi' | 'custom'; filterOps?: Record<string, string>; cacheSeconds?: number };
  caption: L; keys: string[]; fields: Field[]; pages: Record<string, any>; details: Detail[]; audit: boolean;
  api: { enabled: boolean; methods: string[] }; readOnly: boolean; where?: string; filters?: Cond[]; icon?: string; hideFromMenu?: boolean; hideFromHome?: boolean;
  layout?: Record<string, { grid?: DashItem[]; css?: string; js?: string; sections?: { title: L; fields: string[]; style?: 'card' | 'tab' | 'step'; columns?: number; blocks?: { type: 'html' | 'snippet'; html?: L; event?: string }[] }[] }>;
  buttons?: { id: string; label: L; icon?: string; pages: string[]; row?: boolean }[];
}
export interface MenuItem { type: 'table' | 'group' | 'link' | 'report' | 'chart' | 'dashboard' | 'separator' | 'header'; table?: string; page?: string; ref?: string; url?: string; label?: L; icon?: string; items?: MenuItem[]; newWindow?: boolean }
export interface Group { id: string; label: L; admin?: boolean }
export interface Oidc { id: string; label: L; enabled: boolean; issuer: string; clientId: string; scopes?: string; usernameClaim?: string; groupClaim?: string; groupMap?: Record<string, string>; icon?: string }
export interface Security {
  enabled: boolean; mode: 'none' | 'hardcoded' | 'database';
  hardcoded: { username: string; passwordHash: string };
  users: { managed: boolean; table: string; usernameField: string; passwordField: string; emailField: string; fullNameField: string; groupField: string; activeField: string; idField?: string; plainPasswords?: boolean };
  guestAccess: boolean; registration: { enabled: boolean; defaultGroup: string; emailVerify: boolean }; passwordReset: { enabled: boolean };
  captcha: { login: boolean; register: boolean }; passwordPolicy: { minLength: number; requireDigit: boolean; requireUpper: boolean; requireSymbol: boolean };
  maxLoginAttempts: number; sessionMinutes: number; dynamicPermissions: boolean; groups: Group[];
  permissions: Record<string, Record<string, string>>; ownership: Record<string, { field: string }>;
  providers: { ldap: { enabled: boolean; host: string; port: number; baseDn: string; domain: string; bindDn: string; userFilter: string; useTls: boolean; groupMap: Record<string, string> }; oidc: Oidc[]; saml: any };
}
export interface Report { name: string; title: L; table: string; tools?: boolean; filters?: Cond[]; groups: { field: string; interval?: string; desc?: boolean }[]; aggregates: { field: string; fn: string }[]; columns: string[]; showDetails: boolean; crosstab?: { field: string; interval?: string; desc?: boolean } }
export interface Chart { name: string; title: L; table: string; tools?: boolean; filters?: Cond[]; type: string; labelField: string; labelInterval?: string; series: { field: string; fn: string; label?: L; color?: string }[]; limit?: number; sortByValue?: boolean; stacked?: boolean; modifyJs?: string }
export interface DashItem {
  type: 'count' | 'kpi' | 'chart' | 'report' | 'list' | 'html' | 'code' | 'image' | 'frame' | 'button' | 'field' | 'snippet' | 'toolbar' | 'datalist' | 'sys';
  block?: string; // 'sys' block: id of the block of a system page (login form, profile password…)
  id?: string; table?: string; ref?: string; field?: string; fn?: string; width?: number; height?: number; rows?: number; title?: L; html?: L;
  // free layout on the 12-column grid (x, w in columns; y, h in rows of 40px)
  x?: number; y?: number; w?: number; h?: number;
  event?: string; card?: boolean; style?: string; code?: string; url?: string; alt?: string; newWindow?: boolean; icon?: string;
  // "field" block: record by fixed key, URL parameter or first/last
  record?: { mode: 'key' | 'param' | 'first' | 'last'; value?: string };
}
export interface Dashboard { name: string; title: L; items: DashItem[]; page?: boolean; css?: string; js?: string; hideTitle?: boolean }
export interface ProjectMeta {
  formatVersion: number; name: string; title: L; languages: string[]; defaultLanguage: string; defaultConnection: string;
  theme: { name: string; primary: string; mode: string; layout: string; density: string; pack?: string; authPack?: string; primaryOverride?: boolean; userChoices?: boolean };
  pendingTemplates?: string[]; // modules asked for at creation (cms, wiki, helpdesk), created when the first connection is added
  settings: Record<string, any>; output: { dir: string }; mail?: { from?: string; smtpHost?: string; smtpPort?: number; smtpUser?: string }; systemPrefix?: string;
}
export interface Project {
  dir: string; project: ProjectMeta; connections: Connection[]; tables: Table[]; events: Record<string, Record<string, string>>;
  menu: { items: MenuItem[] }; security: Security; lang: Record<string, Record<string, string>>; reports: Report[]; charts: Chart[]; dashboards: Dashboard[]; syspages: Dashboard[];
}
export interface Secrets { connections?: Record<string, string>; oidc?: Record<string, string>; mailPassword?: string; smsPassword?: string; geocodeKey?: string; encryptionKey?: string; deploy?: Record<string, string>; teamServers?: { url: string; user: string; token: string; project: string }[]; team?: { url: string; user: string; token: string; project: string } }
/** Team server run from the designer, and the ones found on the network. */
export interface LocalTeamServer { running: boolean; port: number; dir: string; user: string; lan?: boolean; pid?: number; urls?: string[]; since?: number }
export interface FoundTeamServer { name: string; host: string; port: number; url: string; projects: string[] }
export interface TeamState { connected: boolean; user: string; project: string; role: string; locks: Record<string, { user: string; since: number }>; presence: { id: string; user: string; focus: string }[]; conflicts: string[] }

export type Nav =
  | { kind: 'project' | 'connections' | 'tables' | 'menu' | 'security' | 'events' | 'reports' | 'charts' | 'dashboards' | 'pages' | 'syspages' | 'lang' | 'output' | 'team' }
  | { kind: 'table'; id: string; tab?: string };
