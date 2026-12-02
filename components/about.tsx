"use client";

import { ArrowDown, ArrowUp, ArrowUpRight, Check, CircleAlert, FolderOpen, Heart, RefreshCw } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { checkForRelease, repositoryUrl, webBuildVersion, type ReleaseCheck } from "@/lib/releases";
import { loadSupporters, type SupporterResult } from "@/lib/supporters";
import { GalaxyAvatar, GalaxyBrandMark, GalaxyGlassModal, GalaxyPrimaryButton, GalaxySegmented, GalaxySurfaceButton } from "./galaxy-ui";

function AppInformation({ desktop }: { desktop?: MNotesDesktopBridge }) {
  const [desktopVersion, setDesktopVersion] = useState<string | null>();
  const version = desktop ? desktopVersion : webBuildVersion;
  const [release, setRelease] = useState<ReleaseCheck | { status: "checking" }>();
  const [folderError, setFolderError] = useState(false);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void desktop.getInfo().then(info => {
      if (active) setDesktopVersion(info.version);
    }, () => { if (active) setDesktopVersion(null); });
    return () => { active = false; };
  }, [desktop]);

  async function checkUpdate() {
    setRelease({ status: "checking" });
    try {
      let runningVersion = webBuildVersion;
      if (desktop) {
        runningVersion = desktopVersion ?? (await desktop.getInfo()).version;
        setDesktopVersion(runningVersion);
      }
      setRelease(await checkForRelease(runningVersion));
    } catch {
      setRelease({ status: "error" });
    }
  }

  return (
    <section className="gx-card about-app" aria-label="应用信息">
      <div className="about-identity">
        <GalaxyBrandMark />
        <div>
          <h2>MNotes</h2>
          <p>本地优先的学习笔记，陪你记录、整理和复习。</p>
        </div>
      </div>
      <div className="about-app-details">
        <div className="about-version-row">
          <div><span>当前版本</span> <strong>{version ?? (desktopVersion === null ? "读取失败" : "读取中…")}</strong></div>
          <GalaxySurfaceButton type="button" disabled={release?.status === "checking" || version === undefined}
            onClick={() => void checkUpdate()}>
            <RefreshCw size={15} className={release?.status === "checking" ? "gx-spin" : undefined} />
            {release?.status === "checking" ? "正在检查" : "检查更新"}
          </GalaxySurfaceButton>
        </div>
        <div className="about-release" role="status">
          {release?.status === "latest" && <><Check size={15} />已是最新版</>}
          {release?.status === "error" && <><CircleAlert size={15} />检查失败，可重试</>}
          {release?.status === "empty" && "仓库暂无正式版"}
          {release?.status === "available" && <>
            <span>发现新版本 <strong>{release.version}</strong></span>
            <a className="gx-btn gx-btn-primary" href={release.url} target="_blank" rel="noopener noreferrer">
              查看更新 <ArrowUpRight size={15} />
            </a>
          </>}
        </div>
        <div className="about-links">
          <a className="gx-btn gx-btn-surface" href={repositoryUrl} target="_blank" rel="noopener noreferrer">
            GitHub 仓库 <ArrowUpRight size={15} />
          </a>
          {desktop && <GalaxySurfaceButton type="button" onClick={async () => {
            setFolderError(false);
            try { await desktop.openDataFolder(); } catch { setFolderError(true); }
          }}><FolderOpen size={15} />打开数据目录</GalaxySurfaceButton>}
        </div>
        {folderError && <p role="alert">打开数据目录失败，请重试。</p>}
      </div>
    </section>
  );
}

function Support() {
  const [directory, setDirectory] = useState<SupporterResult>();
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void loadSupporters(controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setDirectory(result);
      setPhase("ready");
    }, () => { if (!controller.signal.aborted) setPhase("error"); });
    return () => controller.abort();
  }, [attempt]);

  const supporters = directory?.data.supporters;
  const [payment, setPayment] = useState<"wechat" | "alipay" | null>(null);
  const supportButton = useRef<HTMLSpanElement>(null);
  function closePayment() {
    setPayment(null);
    supportButton.current?.querySelector("button")?.focus();
  }
  const fromCache = directory?.source === "cache";
  return (
    <div className="gx-card about-community">
      <section className="about-support" aria-labelledby="about-support-title">
        <div>
          <h2 id="about-support-title"><Heart size={19} />支持作者</h2>
          <p>如果 MNotes 对你有帮助，可以自愿支持它的开发。支持与否都不影响功能使用。</p>
        </div>
        <span ref={supportButton}><GalaxyPrimaryButton type="button" aria-haspopup="dialog" onClick={() => setPayment("wechat")}>支持作者</GalaxyPrimaryButton></span>
        {payment && <GalaxyGlassModal dialog title="支持作者" onClose={closePayment}
          footer={<GalaxySurfaceButton autoFocus onClick={closePayment}>完成</GalaxySurfaceButton>}>
          <GalaxySegmented label="支付平台" value={payment} onChange={setPayment}
            options={[{ value: "wechat", label: "微信支付" }, { value: "alipay", label: "支付宝" }]} />
          <img className="support-qr" src={`/support/${payment}.jpg`} alt={payment === "wechat" ? "微信收款码" : "支付宝收款码"} />
          <p>请使用{payment === "wechat" ? "微信" : "支付宝"}扫一扫，自愿支持。</p>
        </GalaxyGlassModal>}
      </section>
      <section className="about-directory" aria-labelledby="about-directory-title">
        <header className="about-directory-header">
          <h2 id="about-directory-title">公开感谢名单</h2>
          {supporters && <span className="about-count">{supporters.length} 位公开署名</span>}
        </header>
        <p>支持时可以选择匿名。经本人同意后，才会在这里展示昵称和可选的头像。</p>
        {supporters && supporters.length > 0 && <>
          <div className="about-list-header">
            <h3>{expanded ? "全部支持者" : "最近支持"}</h3>
            <GalaxySurfaceButton type="button" aria-expanded={expanded} aria-controls="about-supporter-list"
              onClick={() => setExpanded(!expanded)}>
              {expanded ? <>收起 <ArrowUp size={14} /></> : <>查看全部 <ArrowDown size={14} /></>}
            </GalaxySurfaceButton>
          </div>
          <ul className="about-people" id="about-supporter-list" data-expanded={expanded}>
            {(expanded ? supporters : supporters.slice(0, 5)).map(person =>
              <li key={person.id}>
                <GalaxyAvatar name={person.nickname} src={person.avatarUrl ?? ""} />
                <span>{person.nickname}</span>
                {person.platform && <small>{person.platform === "wechat" ? "微信支付" : "支付宝"}</small>}
              </li>)}
          </ul>
        </>}
        <div className="about-list-status" role="status">
          {phase === "loading" && "正在读取名单…"}
          {phase === "error" && "名单暂时无法加载"}
          {phase === "ready" && supporters?.length === 0 && "暂无公开署名的支持者。"}
          {phase === "ready" && fromCache && <span>当前显示上次成功加载的名单。</span>}
        </div>
        {phase !== "loading" && (phase === "error" || fromCache) &&
          <GalaxySurfaceButton type="button" onClick={() => { setPhase("loading"); setAttempt(attempt + 1); }}>
            <RefreshCw size={14} />重新加载名单
          </GalaxySurfaceButton>}
      </section>
    </div>
  );
}

export function About({ desktop, children }: { desktop?: MNotesDesktopBridge; children?: ReactNode }) {
  return <div className="about-page">
    <AppInformation desktop={desktop} />
    {children}
    <Support />
  </div>;
}
