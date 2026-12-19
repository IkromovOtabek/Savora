import { create as qrCreate } from 'qrcode';
import { code128Bars } from '@/lib/labels/code128';

/**
 * Chek pastidagi kod (chek raqami): QR yoki Code 128 shtrix — SVG (server ham, brauzer ham, skriptsiz).
 * Termal printerda o'sha qiymat printerning o'z buyrug'i bilan chiziladi (lib/escpos/commands: GS ( k, GS k).
 */
export default function ReceiptCode({ type, value }: { type: 'barcode' | 'qr'; value: string }) {
  if (type === 'qr') {
    let size = 0;
    let path = '';
    try {
      const m = qrCreate(value, { errorCorrectionLevel: 'M' }).modules;
      size = m.size;
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (m.get(y, x)) path += `M${x} ${y}h1v1h-1z`;
    } catch {
      return null;
    }
    return (
      <svg className="sl-rc-qr" viewBox={`-2 -2 ${size + 4} ${size + 4}`} role="img" aria-label={value} shapeRendering="crispEdges">
        <path d={path} fill="currentColor" />
      </svg>
    );
  }
  const enc = code128Bars(value);
  if (!enc) return null;
  return (
    <svg className="sl-rc-bars" viewBox={`-10 0 ${enc.modules + 20} 40`} preserveAspectRatio="none" role="img" aria-label={value} shapeRendering="crispEdges">
      {enc.bars.map(([x, w], i) => <rect key={i} x={x} y={0} width={w} height={40} fill="currentColor" />)}
    </svg>
  );
}
