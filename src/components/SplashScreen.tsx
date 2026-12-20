import { LogoIcon } from "./icons";

/**
 * Layar pembuka: latar cream dengan logo Kirimsu beranimasi halus saja.
 * Tanpa teks, spinner, atau elemen tambahan. Durasi dan penantian muat
 * data diatur oleh App.
 */
export function SplashScreen() {
  return (
    <div className="splash-screen" role="status" aria-label="Memuat Kirimsu">
      <LogoIcon className="splash-logo" />
    </div>
  );
}
