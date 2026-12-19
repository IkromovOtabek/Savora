'use client';

import { useRef, useState } from 'react';
import Icon from '@/components/icons/Icon';
import CameraCaptureModal from '@/components/ui/CameraCaptureModal';
import { useDict } from '@/lib/i18n/client';
import { tr } from '@/lib/i18n/fmt';

interface Props {
  /** Har bir rasm alohida yashirin katak (`formData.getAll(name)`) */
  name?: string;
  defaultValue?: string[];
  max?: number;
  disabled?: boolean;
}

/** Bir nechta rasm (mijoz hujjatlari, pasport…): kamera yoki galereyadan, ko'pi bilan `max` ta */
export default function MultiImageUploadField({ name = 'photoUrls', defaultValue = [], max = 5, disabled }: Props) {
  const d = useDict();
  const t = d.ui.upload;
  const [urls, setUrls] = useState<string[]>(() => defaultValue.filter(Boolean).slice(0, max));
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const galleryRef = useRef<HTMLInputElement>(null);
  const full = urls.length >= max;

  async function upload(files: File[]) {
    setError('');
    setUploading(true);
    try {
      for (const file of files) {
        const body = new FormData();
        body.append('file', file);
        const res = await fetch('/api/upload', { method: 'POST', body });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || t.error);
        setUrls((prev) => (prev.length >= max ? prev : [...prev, data.url]));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t.error);
    } finally {
      setUploading(false);
    }
  }

  function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []).slice(0, Math.max(0, max - urls.length));
    if (files.length) void upload(files);
    e.target.value = '';
  }

  return (
    <div className="image-upload image-multi">
      {/* `<name>On` — maydon formada bor (hammasi o'chirilsa ham server rasmlarni tozalashi uchun) */}
      <input type="hidden" name={`${name}On`} value="1" />
      {urls.map((u) => <input key={u} type="hidden" name={name} value={u} />)}
      {urls.length > 0 ? (
        <ul className="image-multi-grid">
          {urls.map((u, i) => (
            <li key={u}>
              <a href={u} target="_blank" rel="noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={u} alt={`${t.uploadedAlt} ${i + 1}`} />
              </a>
              {!disabled && (
                <button type="button" className="image-multi-del" onClick={() => setUrls((prev) => prev.filter((x) => x !== u))} aria-label={`${d.common.delete} ${i + 1}`}>
                  <Icon name="close" size={14} />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <div className="image-upload-empty">{t.empty}</div>
      )}
      {!disabled && (
        <div className="image-upload-actions">
          <button type="button" className="btn btn-ghost btn-sm btn-with-icon" disabled={uploading || full} onClick={() => setCameraOpen(true)}>
            <Icon name="camera" size={16} />
            {t.camera}
          </button>
          <button type="button" className="btn btn-ghost btn-sm btn-with-icon" disabled={uploading || full} onClick={() => galleryRef.current?.click()}>
            <Icon name="box" size={16} />
            {t.gallery}
          </button>
          <small className="field-hint">{tr(t.multiCount, { n: urls.length, max })}</small>
        </div>
      )}
      <input ref={galleryRef} type="file" accept="image/*" multiple className="sr-only" onChange={onPick} />
      <CameraCaptureModal
        open={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onCapture={(file) => void upload([file])}
      />
      {uploading && <p className="field-hint">{d.common.loading}</p>}
      {error && <p className="field-hint" style={{ color: 'var(--danger)' }} role="alert">{error}</p>}
    </div>
  );
}
