import React, { useEffect } from 'react';
import { Download, X } from 'lucide-react';
import { isSafeMediaSrc } from '../utils/search';

interface ImageLightboxProps {
  src: string | null;
  alt?: string;
  onClose: () => void;
}

export const ImageLightbox: React.FC<ImageLightboxProps> = ({ src, alt, onClose }) => {
  const safeSrc = src && isSafeMediaSrc(src) ? src : null;

  useEffect(() => {
    if (!safeSrc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [safeSrc, onClose]);

  if (!safeSrc) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Visualização da imagem"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4"
      onClick={onClose}
    >
      <div
        className="relative max-w-4xl max-h-[90vh] flex flex-col items-center gap-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 self-end">
          <a
            href={safeSrc}
            download={`openchat-imagem-${Date.now()}.png`}
            className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 hover:bg-white/20 px-3 py-1.5 text-xs font-medium text-white transition-colors"
          >
            <Download className="h-4 w-4" />
            <span>Salvar</span>
          </a>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar visualização"
            className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <img
          src={safeSrc}
          alt={alt || 'Imagem ampliada'}
          referrerPolicy="no-referrer"
          className="max-h-[82vh] max-w-full rounded-xl object-contain border border-white/10"
        />
      </div>
    </div>
  );
};
