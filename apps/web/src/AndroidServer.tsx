import { Capacitor, registerPlugin } from '@capacitor/core';
import { useState } from 'react';
import './AccountSettings.css';

const pluginName = 'DevelopmentServer';
const developmentServer = registerPlugin<{ choose(): Promise<void> }>(pluginName);

export function hasAndroidServerSwitcher() {
  return Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable(pluginName);
}

export function AndroidServer() {
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState(false);
  if (!hasAndroidServerSwitcher()) return null;

  async function chooseServer() {
    setChoosing(true);
    setError(false);
    try {
      await developmentServer.choose();
    } catch {
      setError(true);
    } finally {
      setChoosing(false);
    }
  }

  return <div className="android-server">
    <div className="flex flex-wrap items-center gap-2">
      <span className="muted">Server</span>
      <strong>{location.protocol === 'https:' ? 'Cloud' : 'Local (USB)'}</strong>
      <button type="button" disabled={choosing} onClick={() => void chooseServer()}>Change server</button>
    </div>
    {error && <p className="error" role="alert">Could not change servers. Try again.</p>}
  </div>;
}
