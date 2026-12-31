import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { useIdentity } from "./use-identity";
import styles from "./account.module.css";

type Props = ReturnType<typeof useIdentity> & { sync?: string; retry: () => void; disabled: boolean; pause: (active: boolean) => void };
const titles = { login: "Sign in", register: "Create account", settings: "Account settings", password: "Change password", delete: "Delete account" };
type View = keyof typeof titles;

function Password({ name, label }: { name: string; label: string }) {
  const [shown, show] = useState(false);
  const fresh = name === "newPassword";
  return <div>
    <label htmlFor={name}>{label}</label>
    <div className={styles.password}>
      <input id={name} name={name} required minLength={fresh ? 12 : 1} maxLength={128}
        autoComplete={fresh ? "new-password" : "current-password"} type={shown ? "text" : "password"}/>
      <button type="button" aria-label={(shown ? "Hide " : "Show ") + label.toLowerCase()} onClick={() => show(!shown)}>{shown ? "Hide" : "Show"}</button>
    </div>
    {fresh && <small>Use 12–128 characters.</small>}
  </div>;
}

export function AccountControl({ identity, refresh, disabled, pause, sync, retry }: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [opened, setOpened] = useState(false);
  const [view, setView] = useState<View>("login");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const user = identity?.user;
  const screen = user ? view === "login" || view === "register" ? "settings" : view : view === "register" ? view : "login";
  const register = screen === "register";
  const initials = user?.name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase();
  useLayoutEffect(() => {
    if (opened) heading.current?.focus();
  }, [opened, screen]);
  function navigate(next: View, message = "") {
    setView(next);
    setError("");
    setNotice(message);
  }
  function open() {
    pause(true);
    setOpened(true);
    navigate(user ? "settings" : "login");
    if (new URLSearchParams(location.search).get("account") === "error") {
      setError("Google sign-in didn’t finish. Try again or use your original sign-in method.");
      history.replaceState(history.state, "", location.pathname);
    }
    dialog.current?.showModal();
  }
  async function action(path: string, body: Record<string, string> = {}) {
    if (pending) return;
    setPending(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/auth/" + path, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
      if (!response.ok) {
        if (response.status === 401 && user) await refresh();
        setError(response.status === 429 ? "Too many attempts. Wait a minute and try again."
          : response.status >= 500 ? "Accounts are unavailable. Try again later."
          : path === "sign-in/email" ? "Check your email and password and try again."
          : path === "sign-up/email" ? "Check your name, email and password."
          : "Check your details or sign in again.");
        return;
      }
      if (path === "sign-in/social") {
        const target = new URL((await response.json()).url);
        if (target.origin === "https://accounts.google.com") window.location.assign(target.href);
        return;
      }
      if (path === "sign-up/email") return navigate("login", "Sign in with your email and password. If you already had an account, use your original password.");
      const next = await refresh(true);
      if (!next || (!next.user && !["sign-out", "delete-user"].includes(path))) {
        setError("Session unavailable. Sign in again when accounts reconnect.");
        return;
      }
      if (path === "update-user" || path === "change-password") navigate("settings", path === "update-user" ? "Name saved." : "Password changed. Other sessions signed out.");
      else dialog.current?.close();
    } catch { setError("Couldn’t reach accounts. Check your connection and try again."); }
    finally { setPending(false); }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (key: string) => String(form.get(key) ?? "");
    const name = value("name").trim();
    const email = value("email").trim();
    const password = value("password");
    const newPassword = value("newPassword");
    if ((register || screen === "settings") && !name) return setError("Enter a display name.");
    if (screen === "register") void action("sign-up/email", { name, email, password: newPassword });
    if (screen === "login") void action("sign-in/email", { email, password });
    if (screen === "settings") void action("update-user", { name });
    if (screen === "password") void action("change-password", { currentPassword: password, newPassword });
    if (screen === "delete") void action("delete-user", { password });
  }
  return <>
    {identity && !disabled && !opened && new URLSearchParams(window.location.search).get("account") === "error" &&
      <span role="alert">Google sign-in failed. Open Account to retry.</span>}
    <button ref={trigger} className={styles.trigger} aria-label={user ? "Account settings" : "Account"} aria-haspopup="dialog"
      disabled={disabled} onClick={open}>{user ? initials : "Account"}</button>
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="account-heading"
      onCancel={event => { if (pending) event.preventDefault(); }}
      onClose={() => {
        pause(false);
        setOpened(false);
        trigger.current?.focus({ preventScroll: true });
      }}>
      <h2 id="account-heading" ref={heading} tabIndex={-1}>{!identity ? "Checking account…" : !identity.configured ? "Guest practice" : titles[screen]}</h2>
      {identity && !identity.configured && <>
        <p>{identity.unavailable ? "Accounts are temporarily unavailable. Guest practice is available. Your sign-in may resume when you reconnect." : "Accounts aren’t configured here. You can time solves and save practice in this browser."}</p>
        <button disabled={pending} onClick={async () => { setPending(true); await refresh(); setPending(false); }}>Check again</button>
      </>}
      {opened && identity?.configured && <form key={screen + user?.id} onSubmit={submit}>
        <fieldset disabled={pending}>
          {!user && <>
            <p>Guest practice stays separate. Signed-in sessions and solves sync across devices.</p>
            {register && <label>Display name<input name="name" autoComplete="nickname" required maxLength={60}/></label>}
            <label>Email<input name="email" type="email" autoComplete="email" required maxLength={254}/></label>
            <Password name={register ? "newPassword" : "password"} label="Password"/>
            <button className="primary">{titles[screen]}</button>
            {identity.google && <button type="button" onClick={() => action("sign-in/social")}>Continue with Google</button>}
            <button className="quiet" type="button" onClick={() => navigate(register ? "login" : "register")}>{register ? "Back to sign in" : "Create account"}</button>
          </>}
          {user && screen === "settings" && <>
            <div><strong>{user.email}</strong><p>{user.password ? "Email and password" : "Google"} · {user.emailVerified ? "Verified email" : "Email not verified"}</p></div>
            <label>Display name<input name="name" required maxLength={60} defaultValue={user.name} autoComplete="nickname"/></label>
            <button className="primary">Save name</button>
            {user.password && <button type="button" onClick={() => navigate("password")}>Change password</button>}
            <p role="status">{sync ?? "Waiting for local storage"}</p>
            {sync && <button type="button" onClick={retry}>Sync now</button>}
            <p>Sign out to return to guest history. Use Settings → Data for backups and guest imports.</p>
            <button type="button" onClick={() => action("sign-out")}>Sign out</button>
            {user.password && <button className={styles.danger} type="button" onClick={() => navigate("delete")}>Delete account</button>}
          </>}
          {user && (screen === "password" || screen === "delete") && <>
            {screen === "delete" && <p>This permanently deletes your account and sessions. Local solves stay on this device but become inaccessible through the account. Export them first in Settings → Data.</p>}
            <Password name="password" label="Current password"/>
            {screen === "password" ? <Password name="newPassword" label="New password"/> :
              <label><input type="checkbox" required/> I understand this cannot be undone.</label>}
            <button className={screen === "delete" ? styles.danger : "primary"}>{titles[screen]}</button>
            <button type="button" onClick={() => navigate("settings")}>Back to account</button>
          </>}
        </fieldset>
      </form>}
      {error && <p role="alert">{error}</p>}
      <div role="status">{pending ? "Please wait…" : notice}</div>
      <button className="quiet" disabled={pending} onClick={() => dialog.current?.close()}>{user ? "Return to solving" : "Continue as guest"}</button>
    </dialog>
  </>;
}
