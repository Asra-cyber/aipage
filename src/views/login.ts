import type { User } from '../db.ts'
import { type AppStatus, DEFAULT_SCOPES } from '../feishu/app.ts'
import { html, type Raw } from '../lib/html.ts'
import type { Step } from '../feishu/connect.ts'
import { copyable, layout, mark, PRODUCT, sheet, type Theme } from './layout.ts'

interface PageOptions {
  theme: Theme
  error?: string
  /** 本机使用时不登录也能写作 */
  local: boolean
}

const panel = (opts: PageOptions & { heading: string }, content: Raw): string =>
  layout({
    title: PRODUCT,
    theme: opts.theme,
    bodyClass: 'login',
    body: html`
<aside class="login-field"><a class="brand" href="/">${mark}${PRODUCT}</a>${opts.local && sheet({ src: '/templates/feishu/weekly', title: '', width: 900 })}</aside>
<main class="login-panel">
  <h1>${opts.heading}</h1>
  <p class="login-lead">连接飞书账号，把写好的内容转成飞书文档。</p>
  ${opts.error && html`<p class="alert" role="alert">${opts.error}</p>`}
  ${content}
  ${opts.local && html`<p class="muted"><a href="/">先不登录，继续写作</a></p>`}
</main>`,
  })

export interface LoginOptions extends PageOptions {
  next: string
  status: AppStatus
  redirectUri: string
  safetyUrl: string
  permissionUrl: string
}

export function loginPage(opts: LoginOptions): string {
  const { status } = opts
  return panel({ ...opts, heading: '登录飞书' }, html`
  ${status.problem && html`<p class="alert" role="alert">${status.problem}</p>`}
  ${!status.redirectReady && html`
  <section class="setup">
    <h2>登录前，先登记回调地址</h2>
    <p>飞书应用还没有登记这个网站的地址，现在登录会报错。打开应用的<a href="${opts.safetyUrl}" target="_blank" rel="noopener">安全设置</a>，把下面的地址添加到「重定向 URL」，然后刷新本页：</p>
    ${copyable(opts.redirectUri)}
  </section>`}
  <a class="button button-primary button-large" href="/auth/login?next=${encodeURIComponent(opts.next)}">使用飞书登录</a>
  <p class="muted">登录后，本工具以你的身份创建飞书文档，也只会改动它自己创建的那些。</p>
  ${status.missing.length > 0 && html`
  <p class="muted">应用还没有开通这些权限：${status.missing.map((c) => c.name).join('、')}。用到这些内容时无法转成飞书文档，可以<a href="${opts.permissionUrl}" target="_blank" rel="noopener">去开通</a>，发布后重新登录。</p>`}`)
}

/** 等用户在飞书里点确认。应用建好后自动去授权，授权完自动回到原来的页面 */
export function waitingPage(opts: { theme: Theme; next: string; step: Step; manual: boolean; existing: boolean }): string {
  const isApp = opts.step === 'app'
  return panel({ theme: opts.theme, local: true, heading: isApp ? '在飞书里点一下确认' : '在飞书里授权登录' }, html`
<div id="waiting" data-next="${isApp ? `/auth/login?next=${encodeURIComponent(opts.next)}` : opts.next}">
  <p>${isApp ? (opts.existing ? '飞书会给你的应用补上写文档需要的权限。' : '第一次使用时，飞书会创建一个只属于你的应用，并开通写文档需要的权限。') : '授权之后，aipage 就能以你的身份创建飞书文档。'}完成后，这个页面会自动继续。</p>
  <p class="waiting-state" role="status" id="waiting-state">等待确认</p>
  <a class="button button-primary button-large" href="/auth/connect/open?step=${opts.step}" target="_blank" rel="noopener" id="waiting-open">${isApp ? '打开飞书确认页' : '去飞书授权'}</a>
</div>
${isApp && opts.manual && html`<p class="muted">不能自动创建，或者想用已有的应用？<a href="/login?manual=1">手动填写</a></p>`}`)
}

const SCOPES_JSON = JSON.stringify({ scopes: { tenant: [], user: DEFAULT_SCOPES } }, null, 2)

/** 手动绑定飞书应用。formAllowed 为 false 时说明管理员该怎么做 */
export function setupPage(opts: PageOptions & { redirectUri: string; appId: string; formAllowed: boolean }): string {
  if (!opts.formAllowed) {
    return panel({ ...opts, heading: '还没有连接飞书应用' }, html`
<section class="setup">
  <p>请管理员在服务器上运行下面的命令，在飞书里点一次确认，然后刷新本页：</p>
  ${copyable('~/.aipage/service connect')}
  <p class="muted">也可以设置环境变量 <code>FEISHU_APP_ID</code> 和 <code>FEISHU_APP_SECRET</code>，重启服务。</p>
</section>`)
  }
  return panel({ ...opts, heading: '手动连接飞书应用' }, html`
<section class="setup">
  <ol>
    <li>打开<a href="https://open.feishu.cn/app${opts.appId && `/${opts.appId}`}" target="_blank" rel="noopener">飞书开发者后台</a>${opts.appId ? '中的应用' : '，创建一个企业自建应用'}，在「安全设置」添加重定向 URL：${copyable(opts.redirectUri)}</li>
    <li>在「权限管理」用「批量导入」开通权限，然后创建版本并发布。
      <details><summary>查看权限清单</summary>${copyable(SCOPES_JSON)}</details></li>
    <li>在「凭证与基础信息」复制凭证，填到这里：
      <form class="setup-form" method="post" action="/setup">
        <label>App ID<input name="app_id" value="${opts.appId}" required autocomplete="off" spellcheck="false" placeholder="cli_…"></label>
        <label>App Secret<input name="app_secret" type="password" required autocomplete="off"></label>
        <button class="button button-primary">保存并继续</button>
      </form>
      <p class="muted">App Secret 加密保存在运行这个服务的电脑上。</p></li>
  </ol>
</section>`)
}

export function devicePage(opts: { theme: Theme; user: User; code: string; state: 'confirm' | 'done' | 'expired' }): string {
  return layout({
    title: '命令行登录',
    theme: opts.theme,
    bodyClass: 'login',
    body: html`
<aside class="login-field"><a class="brand" href="/">${mark}${PRODUCT}</a></aside>
<main class="login-panel">
  <h1>${{ confirm: '允许命令行登录？', done: '已允许登录', expired: '登录请求已失效' }[opts.state]}</h1>
  ${opts.state === 'confirm' && html`
  <p class="login-lead">请核对代码与终端里显示的一致。允许后，该命令行可以用「${opts.user.name}」的身份读写这里的文档，并创建飞书文档。</p>
  <p class="device-code">${opts.code}</p>
  <form method="post" action="/auth/device"><input type="hidden" name="code" value="${opts.code}"><button class="button button-primary button-large">允许</button></form>`}
  ${opts.state === 'done' && html`<p class="login-lead">可以关闭这个页面，回到终端继续。</p>`}
  ${opts.state === 'expired' && html`<p class="login-lead">请在终端重新运行 aipage login。</p>`}
</main>`,
  })
}

/** 文档不存在和没有权限用同一个页面，不透露是哪一种 */
export function missingPage(opts: { theme: Theme }): string {
  return layout({
    title: '打不开这篇文档',
    theme: opts.theme,
    bodyClass: 'login',
    body: html`
<aside class="login-field"><a class="brand" href="/">${mark}${PRODUCT}</a></aside>
<main class="login-panel">
  <h1>打不开这篇文档</h1>
  <p class="login-lead">它可能已经删除，或者还没有分享给你。请让作者在文档右上角的菜单里点「分享」，选择「登录后可看」或「任何人可看」。</p>
  <a class="button button-primary button-large" href="/">看我的文档</a>
</main>`,
  })
}
