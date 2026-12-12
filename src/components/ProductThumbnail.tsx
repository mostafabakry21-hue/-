import React, { memo, useEffect, useState } from 'react';
import { Coffee, Package, Pill, Shirt, UtensilsCrossed } from 'lucide-react';
import {
  resolveProductThumbnail,
  type ThumbnailFallbackKind,
} from '../lib/productThumbnails';

interface ProductThumbnailProps {
  name: string;
  imageUrl?: string | null;
  categoryName?: string;
  categoryColor?: string | null;
  className?: string;
  imgClassName?: string;
}

function getFallbackSurface(kind: ThumbnailFallbackKind) {
  switch (kind) {
    case 'pharmacy':
      return {
        gradient: 'from-emerald-50 to-teal-100/80 text-emerald-700',
        Icon: Pill,
      };
    case 'laundry':
      return {
        gradient: 'from-sky-50 to-blue-100/80 text-sky-700',
        Icon: Shirt,
      };
    case 'drink':
      return {
        gradient: 'from-amber-50 to-orange-100/70 text-amber-800',
        Icon: Coffee,
      };
    case 'food':
      return {
        gradient: 'from-emerald-50 to-slate-100 text-emerald-800',
        Icon: UtensilsCrossed,
      };
    default:
      return {
        gradient: 'from-slate-50 to-slate-200/80 text-slate-600',
        Icon: Package,
      };
  }
}

export const ProductThumbnail = memo<ProductThumbnailProps>(
  ({
    name,
    imageUrl,
    categoryName = '',
    className = 'w-14 aspect-[4/3] rounded-xl',
    imgClassName = '',
  }) => {
    const resolved = resolveProductThumbnail(name || 'صنف', imageUrl, categoryName);
    const [primaryFailed, setPrimaryFailed] = useState(false);
    const [fallbackFailed, setFallbackFailed] = useState(false);

    useEffect(() => {
      setPrimaryFailed(false);
      setFallbackFailed(false);
    }, [resolved.primarySrc, resolved.fallbackPhotoSrc]);

    const activeSrc = !primaryFailed
      ? resolved.primarySrc
      : !fallbackFailed
        ? resolved.fallbackPhotoSrc
        : null;

    const isUsingCustomSrc =
      !primaryFailed &&
      Boolean(resolved.primarySrc) &&
      resolved.fallbackPhotoSrc !== null;

    const activePositionClass = isUsingCustomSrc
      ? 'object-center'
      : resolved.objectPositionClass;

    const { gradient, Icon } = getFallbackSurface(resolved.fallbackKind);

    return (
      <div
        className={`relative overflow-hidden bg-slate-100 border border-[#E2E8F0] shrink-0 select-none ${className}`}
      >
        {activeSrc ? (
          <img
            src={activeSrc}
            alt={name || 'صنف'}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => {
              if (!primaryFailed) {
                setPrimaryFailed(true);
              } else {
                setFallbackFailed(true);
              }
            }}
            className={`w-full h-full object-cover ${activePositionClass} ${imgClassName}`}
          />
        ) : (
          <div
            className={`w-full h-full bg-gradient-to-br ${gradient} flex items-center justify-center`}
            aria-label={name || 'صنف'}
          >
            <Icon className="w-1/3 h-1/3 min-w-[18px] min-h-[18px] opacity-80" strokeWidth={1.75} />
          </div>
        )}
      </div>
    );
  }
);

ProductThumbnail.displayName = 'ProductThumbnail';
