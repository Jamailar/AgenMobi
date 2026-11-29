import { useApp } from '../app-context';
import { BrandMark } from '../icons';
import { Button, Kbd, useTabIndicator } from '../ui';
import { ModelSettings } from '../agent/ModelSettings';
import { Mcp } from './Ai';
import { BackHome } from './BackHome';
import type { SettingsTab } from '../types';

const isMac = navigator.platform.toLowerCase().includes('mac');
const mod = isMac ? '⌘' : 'Ctrl+';

const shortcuts: [string, string][] = [
  ['返回 / 主页 / 最近任务', `${mod}1  ${mod}2  ${mod}3`], ['音量', `${mod}↑  ${mod}↓`], ['回车', 'Enter'],
  ['粘贴 Mac 剪贴板到手机', `${mod}V`], ['回到设备墙', 'Esc'], ['选中全部在线设备', `${mod}A`], ['多选设备', `${mod} 点击`],
];

const tabs: { id: SettingsTab; label: string }[] = [
  { id: 'general', label: '通用' }, { id: 'model', label: 'AI 模型' }, { id: 'mcp', label: '外部客户端' },
];

export function SettingsPage() {
  const { state, settingsTab, openSettings } = useApp();
  const tabsRef = useTabIndicator<HTMLDivElement>();
  return <section className="page">
    <header className="page-head page-head-3 drag">
      <div className="title"><BackHome /><h1>设置</h1></div>
      <div className="tabs tabs-pill tabs-seg" role="tablist" aria-label="设置" ref={tabsRef}>
        {tabs.map(tab => <button key={tab.id} type="button" role="tab" aria-selected={settingsTab === tab.id}
          className={settingsTab === tab.id ? 'active' : ''} onClick={() => openSettings(tab.id)}>
          {tab.label}
          {tab.id === 'model' && !state.agent.ready && <span className="dot dot-warn" />}
          {tab.id === 'general' && state.adbError && <span className="dot dot-danger" />}
        </button>)}
      </div>
      <div />
    </header>
    <div key={settingsTab} className="page-body narrow settings tab-pane">
      {settingsTab === 'general' && <General />}
      {settingsTab === 'model' && <ModelSettings />}
      {settingsTab === 'mcp' && <Mcp />}
    </div>
  </section>;
}

function General() {
  const { state, run } = useApp();
  return <>
    <section className="block">
      <h2>adb</h2>
      <div className="row between">
        <span className={`mono ${state.adbPath ? 'muted' : 'tone-danger'}`}>{state.adbPath ?? '未找到 adb'}</span>
        <div className="row">
          {!state.adbPath && <Button size="sm" variant="ghost" onClick={() => void run('openAdbDownload')}>下载 Platform Tools</Button>}
          <Button size="sm" variant="secondary" onClick={() => void run('setAdbPath')}>{state.adbPath ? '更换…' : '选择 adb…'}</Button>
        </div>
      </div>
      {state.adbError && <p className="hint tone-danger">{state.adbError}</p>}
      <p className="hint">更换后应用会重新启动。</p>
    </section>

    <section className="block">
      <h2>iPhone</h2>
      <div className="row between">
        <span className={`mono ${state.ios?.state === 'ready' ? 'muted' : 'tone-danger'}`}>
          {state.ios?.state === 'ready' ? `pymobiledevice3 ${state.ios.version ?? ''}` : state.ios?.state === 'checking' || !state.ios ? '正在检查…' : state.ios.error}
        </span>
      </div>
      <p className="hint">支持 iOS 27 及以上、USB 连接的 iPhone。需要在 Mac 上运行 <span className="mono">pipx install pymobiledevice3</span>，并在手机上打开「开发者模式」。</p>
    </section>

    <section className="block">
      <h2>快捷键</h2>
      <dl className="tools">
        {shortcuts.map(([label, keys]) => <div key={label}><dt>{label}</dt><dd>{keys.split('  ').map(key => <Kbd key={key}>{key}</Kbd>)}</dd></div>)}
      </dl>
      <p className="hint">在手机画面上滚动鼠标滚轮或触控板，可以直接滚动页面。</p>
    </section>

    <section className="block about">
      <BrandMark size={40} />
      <div>
        <strong>AgenMobi{state.version ? ` ${state.version}` : ''}</strong>
        <p className="hint">基于 scrcpy 3.3.3 与 Tango ADB</p>
      </div>
    </section>
  </>;
}
