import { useApp } from '../app-context';
import { SUPPORTED_LOCALES, useLocale } from '../i18n';
import { BrandMark } from '../icons';
import { Button, Kbd, useTabIndicator } from '../ui';
import { ModelSettings } from '../agent/ModelSettings';
import { McpAccess, RemoteAccess } from '../web/Settings';
import { WebLatency } from '../web/Latency';
import { HistoryPanel } from '../web/History';
import { BackHome } from './BackHome';
import type { SettingsTab } from '../types';

const isMac = navigator.platform.toLowerCase().includes('mac');
const mod = isMac ? '⌘' : 'Ctrl+';

export function SettingsPage() {
  const { state, settingsTab, openSettings } = useApp();
  const web = window.agenmobi.web;
  const { t } = useLocale();
  const tabsRef = useTabIndicator<HTMLDivElement>();
  const tabs: { id: SettingsTab; label: string }[] = [
    { id: 'general', label: t('settings.tabGeneral') },
    { id: 'remote', label: t('access.remote') },
    { id: 'mcp', label: 'MCP' },
    web ? { id: 'history', label: t('access.history') } : { id: 'model', label: t('settings.tabModel') },
  ];
  return <section className="page">
    <header className="page-head settings-header page-head-3 drag">
      <div className="title"><BackHome /><h1>{t('settings.title')}</h1></div>
      <div className="tabs tabs-pill tabs-seg" role="tablist" aria-label={t('settings.aria')} ref={tabsRef}>
        {tabs.map(tab => <button key={tab.id} type="button" role="tab" aria-selected={settingsTab === tab.id}
          className={settingsTab === tab.id ? 'active' : ''} onClick={() => openSettings(tab.id)}>
          {tab.label}
          {tab.id === 'model' && !state.agent.ready && <span className="dot dot-warn" />}
          {tab.id === 'general' && state.adbError && <span className="dot dot-danger" />}
        </button>)}
      </div>
      {web && <div className="row settings-exit">
        <WebLatency />
        <Button variant="ghost" size="sm" onClick={() => void web.logout()}>{t('web.logout')}</Button>
      </div>}
    </header>
    <div key={settingsTab} className="page-body narrow settings access-settings tab-pane">
      {settingsTab === 'general' && <General />}
      {settingsTab === 'remote' && <RemoteAccess />}
      {settingsTab === 'mcp' && <McpAccess />}
      {settingsTab === 'model' && !web && <ModelSettings />}
      {settingsTab === 'history' && web && <HistoryPanel />}
    </div>
  </section>;
}

function General() {
  const { state, run } = useApp();
  const { locale, setLocale, t } = useLocale();
  const langTabsRef = useTabIndicator<HTMLDivElement>();
  const shortcuts: [string, string][] = [
    [t('settings.shortcutNav'), `${mod}1  ${mod}2  ${mod}3`],
    [t('settings.shortcutVolume'), `${mod}↑  ${mod}↓`],
    [t('settings.shortcutEnter'), 'Enter'],
    [t('settings.shortcutPaste'), `${mod}V`],
    [t('settings.shortcutWall'), 'Esc'],
    [t('settings.shortcutSelectAll'), `${mod}A`],
    [t('settings.shortcutMultiSelect'), t('settings.shortcutMultiSelectKey', { mod })],
  ];
  return <>
    <section className="block">
      <div className="row between">
        <h2>{t('settings.languageTitle')}</h2>
        <div className="tabs tabs-pill tabs-seg" role="tablist" aria-label={t('settings.languageAria')} ref={langTabsRef}>
          {SUPPORTED_LOCALES.map(item => <button key={item.id} type="button" role="tab" aria-selected={locale === item.id}
            className={locale === item.id ? 'active' : ''} onClick={() => setLocale(item.id)}>
            {item.label}
          </button>)}
        </div>
      </div>
      <p className="hint">{t('settings.languageHint')}</p>
    </section>

    {!window.agenmobi.web && <>
    <section className="block">
      <h2>ADB</h2>
      <div className="row between">
        <span className={`mono ${state.adbPath ? 'muted' : 'tone-danger'}`}>{state.adbPath ?? t('settings.adbNotFound')}</span>
        <div className="row">
          {!state.adbPath && <Button size="sm" variant="ghost" onClick={() => void run('openAdbDownload')}>{t('connect.downloadTools')}</Button>}
          <Button size="sm" variant="secondary" onClick={() => void run('setAdbPath')}>{state.adbPath ? t('settings.adbReplace') : t('settings.adbSelect')}</Button>
        </div>
      </div>
      {state.adbError && <p className="hint tone-danger">{state.adbError}</p>}
      <p className="hint">{t('settings.adbRestartHint')}</p>
    </section>

    {state.platform !== 'win32' && <section className="block">
      <h2>{t('settings.iosTitle')}</h2>
      <div className="row between">
        <span className={`mono ${state.ios?.state === 'ready' ? 'muted' : 'tone-danger'}`}>
          {state.ios?.state === 'ready' ? `pymobiledevice3 ${state.ios.version ?? ''}` : state.ios?.state === 'checking' || !state.ios ? t('settings.iosChecking') : state.ios.error}
        </span>
      </div>
      <p className="hint">{t('settings.iosHintPrefix')}<span className="mono">pipx install pymobiledevice3</span>{t('settings.iosHintSuffix')}</p>
    </section>}
    </>}

    <section className="block">
      <details className="access-disclosure">
      <summary>{t('settings.shortcutsTitle')}</summary>
      <dl className="tools">
        {shortcuts.map(([label, keys]) => <div key={label}><dt>{label}</dt><dd>{keys.split('  ').map(key => <Kbd key={key}>{key}</Kbd>)}</dd></div>)}
      </dl>
      <p className="hint">{t('settings.scrollHint')}</p>
      </details>
    </section>

    <section className="block about">
      <BrandMark size={40} />
      <div>
        <strong>AgenMobi{state.version ? ` ${state.version}` : ''}</strong>
        <p className="hint">{state.host || t('settings.aboutBase')}</p>
      </div>
    </section>
  </>;
}
