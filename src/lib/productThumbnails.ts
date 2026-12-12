import dishArabicCoffeeImg from '../assets/images/dish_arabic_coffee_1797059802369.jpg';
import dishBeefBurgerImg from '../assets/images/dish_beef_burger_1797059752380.jpg';
import dishBuffaloWingsImg from '../assets/images/dish_buffalo_wings_1797059844740.jpg';
import dishCaesarSaladImg from '../assets/images/dish_caesar_salad_1797059768717.jpg';
import dishCheesecakeBrownieImg from '../assets/images/dish_cheesecake_brownie_1797059785715.jpg';
import dishChickenBurgerImg from '../assets/images/dish_chicken_burger_1797059751489.jpg';
import dishChickenMasalaImg from '../assets/images/dish_chicken_masala_1797059895759.jpg';
import dishEspressoTurkishImg from '../assets/images/dish_espresso_turkish_1797059877580.jpg';
import dishFettuccineAlfredoImg from '../assets/images/dish_fettuccine_alfredo_1797059897586.jpg';
import dishFrenchFriesImg from '../assets/images/dish_french_fries_1797059751839.jpg';
import dishFreshJuiceImg from '../assets/images/dish_fresh_juice_1797059784639.jpg';
import dishFreshSaladImg from '../assets/images/dish_fresh_salad_1797059768468.jpg';
import dishGrilledChickenImg from '../assets/images/dish_grilled_chicken_1797059767245.jpg';
import dishHotCappuccinoImg from '../assets/images/dish_hot_cappuccino_1797059802979.jpg';
import dishHotTeaImg from '../assets/images/dish_hot_tea_1797059827609.jpg';
import dishHummusMezzeImg from '../assets/images/dish_hummus_mezze_1797059769125.jpg';
import dishIcedLatteImg from '../assets/images/dish_iced_latte_1797059802666.jpg';
import dishKabsaBiryaniImg from '../assets/images/dish_kabsa_biryani_1797059769056.jpg';
import dishKebabGrillsImg from '../assets/images/dish_kebab_grills_1797059751304.jpg';
import dishKunafaBaklavaImg from '../assets/images/dish_kunafa_baklava_1797059784886.jpg';
import dishLasagnaCleanImg from '../assets/images/dish_lasagna_clean_1797059895199.jpg';
import dishLemonMojitoImg from '../assets/images/dish_lemon_mojito_1797059896654.jpg';
import dishManakishFatayerImg from '../assets/images/dish_manakish_fatayer_1797059784681.jpg';
import dishMargheritaPizzaImg from '../assets/images/dish_margherita_pizza_1797059843699.jpg';
import dishOkraTagineImg from '../assets/images/dish_okra_tagine_1797059877813.jpg';
import dishPizzaPepperoniImg from '../assets/images/dish_pizza_pepperoni_clean_1797059843301.jpg';
import dishPomegranateCoolerImg from '../assets/images/dish_pomegranate_cooler_1797059877562.jpg';
import dishSambosaKibbehImg from '../assets/images/dish_sambosa_kibbeh_1797059768024.jpg';
import dishShawarmaWrapImg from '../assets/images/dish_shawarma_wrap_1797059752724.jpg';
import dishSteakChopsImg from '../assets/images/dish_steak_chops_clean_1797059843514.jpg';
import dishTiramisuOmaliImg from '../assets/images/dish_tiramisu_omali_1797059843874.jpg';
import dishWaterSodaImg from '../assets/images/dish_water_soda_1797059802993.jpg';
import { readSafeStorageJSON, safeLocalStorageSet } from './security';

const PRODUCT_IMAGES_STORAGE_KEY = 'kashi_product_images_v1';

export type ThumbnailFallbackKind =
  | 'pharmacy'
  | 'laundry'
  | 'food'
  | 'drink'
  | 'general';

export interface ResolvedProductThumbnail {
  primarySrc: string | null;
  fallbackPhotoSrc: string | null;
  objectPositionClass: string;
  fallbackKind: ThumbnailFallbackKind;
}

interface PhotoMatch {
  photoSrc: string | null;
  objectPositionClass: string;
  fallbackKind: ThumbnailFallbackKind;
}

function matchFoodPhotography(name: string, categoryName = ''): PhotoMatch {
  const n = `${name} ${categoryName}`.toLowerCase();

  // Non-restaurant activities (Pharmacy / Laundry) keep clean minimalist icons unless user uploads an image
  if (
    n.includes('دواء') ||
    n.includes('صيدل') ||
    n.includes('فيتامين') ||
    n.includes('كبسول') ||
    n.includes('شراب دوائي') ||
    n.includes('مرهم') ||
    n.includes('كمامة') ||
    n.includes('معقم')
  ) {
    return { photoSrc: null, objectPositionClass: 'object-center', fallbackKind: 'pharmacy' };
  }

  if (
    n.includes('مغسل') ||
    n.includes('غسيل') ||
    n.includes('كوي') ||
    n.includes('منظف') ||
    n.includes('صابون') ||
    n.includes('مسحوق')
  ) {
    return { photoSrc: null, objectPositionClass: 'object-center', fallbackKind: 'laundry' };
  }

  // 1. Cold Drinks & Iced Coffee (specific match before generic tea/coffee/mint)
  if (n.includes('سبانش') || n.includes('آيس') || n.includes('بارد') && n.includes('لاتيه')) {
    return { photoSrc: dishIcedLatteImg, objectPositionClass: 'object-center', fallbackKind: 'drink' };
  }
  if (n.includes('مياه') || n.includes('غازي') || n.includes('بيبسي') || n.includes('كولا')) {
    return { photoSrc: dishWaterSodaImg, objectPositionClass: 'object-center', fallbackKind: 'drink' };
  }
  if (n.includes('رمان') && !n.includes('ورق') && !n.includes('فتوش') && !n.includes('سبانخ') && !n.includes('جرجير') || n.includes('فراولة')) {
    return { photoSrc: dishPomegranateCoolerImg, objectPositionClass: 'object-center', fallbackKind: 'drink' };
  }
  if ((n.includes('ليمون') && n.includes('نعناع')) || n.includes('موهيتو')) {
    return { photoSrc: dishLemonMojitoImg, objectPositionClass: 'object-center', fallbackKind: 'drink' };
  }
  if (n.includes('عصير') || n.includes('كوكتيل') || n.includes('سموذي') || n.includes('مشروبات باردة')) {
    return { photoSrc: dishFreshJuiceImg, objectPositionClass: 'object-center', fallbackKind: 'drink' };
  }

  // 2. Hot Drinks
  if (n.includes('دلة') || n.includes('قهوة عربية')) {
    return { photoSrc: dishArabicCoffeeImg, objectPositionClass: 'object-center', fallbackKind: 'drink' };
  }
  if (n.includes('تركية') || n.includes('إسبريسو') || n.includes('v60') || n.includes('مختصة')) {
    return { photoSrc: dishEspressoTurkishImg, objectPositionClass: 'object-center', fallbackKind: 'drink' };
  }
  if (n.includes('كابتشينو') || n.includes('لاتيه') || n.includes('فلات وايت')) {
    return { photoSrc: dishHotCappuccinoImg, objectPositionClass: 'object-center', fallbackKind: 'drink' };
  }
  if (n.includes('شاي') || n.includes('كرك') || n.includes('سحلب') || n.includes('يانسون') || n.includes('مشروبات ساخنة')) {
    return { photoSrc: dishHotTeaImg, objectPositionClass: 'object-center', fallbackKind: 'drink' };
  }

  // 3. Burgers & Shawarma (chicken burger distinct from beef burger, shawarma distinct from burgers)
  if (n.includes('شاورما') || n.includes('صاروخ') || n.includes('راب') || n.includes('تورتيلا')) {
    return { photoSrc: dishShawarmaWrapImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }
  if (n.includes('برجر') && (n.includes('دجاج') || n.includes('كريسبي'))) {
    return { photoSrc: dishChickenBurgerImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }
  if (n.includes('برجر') || n.includes('سماش')) {
    return { photoSrc: dishBeefBurgerImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }

  // 4. Appetizers & Fries
  if (n.includes('بطاطس') || n.includes('ودجز')) {
    return { photoSrc: dishFrenchFriesImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }
  if (n.includes('بافلو') || n.includes('موزاريلا') || n.includes('حلقات بصل')) {
    return {
      photoSrc: dishBuffaloWingsImg,
      objectPositionClass: n.includes('بافلو') ? 'object-left' : n.includes('حلقات') ? 'object-right' : 'object-center',
      fallbackKind: 'food',
    };
  }
  if (n.includes('كبة') || n.includes('سمبوسة')) {
    return { photoSrc: dishSambosaKibbehImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }
  if (n.includes('حمص') || n.includes('متبل') || n.includes('ورق عنب')) {
    return { photoSrc: dishHummusMezzeImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }

  // 5. Salads
  if (n.includes('سيزر') || n.includes('تونة') || n.includes('كولسلو')) {
    return { photoSrc: dishCaesarSaladImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }
  if (
    n.includes('تبولة') ||
    n.includes('فتوش') ||
    n.includes('سلطة') ||
    n.includes('جرجير') ||
    n.includes('يونانية') ||
    n.includes('كينوا') ||
    n.includes('سلطات')
  ) {
    return { photoSrc: dishFreshSaladImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }

  // 6. Grills & Steaks
  if (n.includes('ستيك') || n.includes('ريش')) {
    return { photoSrc: dishSteakChopsImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }
  if (n.includes('على الفحم') || n.includes('أجنحة دجاج مشوية')) {
    return { photoSrc: dishGrilledChickenImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }
  if (
    n.includes('كباب') ||
    n.includes('شيش') ||
    n.includes('أوصال') ||
    n.includes('مشاوي') ||
    n.includes('مشوي') ||
    n.includes('عرايس') ||
    n.includes('كفتة') ||
    n.includes('طرب') ||
    n.includes('وجبات مشوية')
  ) {
    return { photoSrc: dishKebabGrillsImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }

  // 7. Pizza & Bakery
  if (n.includes('منقوشة') || n.includes('فطيرة') || n.includes('فطائر') || n.includes('صفيحة')) {
    return { photoSrc: dishManakishFatayerImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }
  if (n.includes('بيبروني') || n.includes('رانش') || n.includes('كالزوني')) {
    return { photoSrc: dishPizzaPepperoniImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }
  if (n.includes('بيتزا') || n.includes('مارجريتا') || n.includes('أربع أجبان')) {
    return { photoSrc: dishMargheritaPizzaImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }

  // 8. Mains (Pasta, Tagine, Masala, Rice)
  if (n.includes('فوتوتشيني') || n.includes('ألفريدو')) {
    return { photoSrc: dishFettuccineAlfredoImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }
  if (n.includes('لازانيا') || n.includes('مكرونة') || n.includes('بولونيز') || n.includes('باستا')) {
    return { photoSrc: dishLasagnaCleanImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }
  if (n.includes('طاجن') || n.includes('بامية')) {
    return { photoSrc: dishOkraTagineImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }
  if (n.includes('مسالا') || n.includes('إيدام') || n.includes('نان')) {
    return { photoSrc: dishChickenMasalaImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }
  if (
    n.includes('كبسة') ||
    n.includes('مندي') ||
    n.includes('برياني') ||
    n.includes('مقلوبة') ||
    n.includes('بخاري') ||
    n.includes('مسخن') ||
    n.includes('أرز') ||
    n.includes('أطباق رئيسية')
  ) {
    return { photoSrc: dishKabsaBiryaniImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }

  // 9. Desserts
  if (n.includes('أم علي') || n.includes('تيراميسو')) {
    return { photoSrc: dishTiramisuOmaliImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }
  if (n.includes('تشيز كيك') || n.includes('براونيز') || n.includes('مولتن') || n.includes('لافا') || n.includes('كيك')) {
    return { photoSrc: dishCheesecakeBrownieImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }
  if (
    n.includes('كنافة') ||
    n.includes('بقلاوة') ||
    n.includes('لقيمات') ||
    n.includes('مهلبية') ||
    n.includes('حلويات')
  ) {
    return { photoSrc: dishKunafaBaklavaImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }

  // Generic restaurant fallback
  if (n.includes('مطعم') || n.includes('وجب') || n.includes('أكل') || n.includes('طعام')) {
    return { photoSrc: dishKabsaBiryaniImg, objectPositionClass: 'object-center', fallbackKind: 'food' };
  }

  return { photoSrc: null, objectPositionClass: 'object-center', fallbackKind: 'general' };
}

export function sanitizeImageUrlInput(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > 350_000) return null;

  if (trimmed.startsWith('data:image/')) {
    const allowedPrefix = /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i;
    return allowedPrefix.test(trimmed) ? trimmed : null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export function resolveProductThumbnail(
  productName: string,
  customImageUrl?: string | null,
  categoryName = ''
): ResolvedProductThumbnail {
  const safeCustom = sanitizeImageUrlInput(customImageUrl);
  const matched = matchFoodPhotography(productName, categoryName);

  if (safeCustom) {
    return {
      primarySrc: safeCustom,
      fallbackPhotoSrc: matched.photoSrc,
      objectPositionClass: matched.objectPositionClass,
      fallbackKind: matched.fallbackKind,
    };
  }

  return {
    primarySrc: matched.photoSrc,
    fallbackPhotoSrc: null,
    objectPositionClass: matched.objectPositionClass,
    fallbackKind: matched.fallbackKind,
  };
}

export function resolveProductImageSrc(
  productName: string,
  customImageUrl?: string | null,
  categoryName = ''
): string | null {
  const resolved = resolveProductThumbnail(productName, customImageUrl, categoryName);
  return resolved.primarySrc || resolved.fallbackPhotoSrc;
}

export function loadLocalProductImageMap(): Record<string, string> {
  return readSafeStorageJSON<Record<string, string>>(
    PRODUCT_IMAGES_STORAGE_KEY,
    {},
    (raw) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        const clean = sanitizeImageUrlInput(v);
        if (k && clean) out[k] = clean;
      }
      return out;
    },
    true
  );
}

export function setLocalProductImageOverride(productId: string, imageUrl: string | null): void {
  if (!productId) return;
  const current = loadLocalProductImageMap();
  const clean = sanitizeImageUrlInput(imageUrl);
  if (clean) {
    current[productId] = clean;
  } else {
    delete current[productId];
  }
  safeLocalStorageSet(PRODUCT_IMAGES_STORAGE_KEY, JSON.stringify(current));
}

export async function compressImageFileToDataUrl(
  file: File,
  maxDimension = 480,
  quality = 0.8
): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('يرجى اختيار ملف صورة صالح (PNG, JPG, WebP).');
  }
  if (file.size > 8 * 1024 * 1024) {
    throw new Error('حجم الصورة كبير جداً (الحد الأقصى 8 ميجابايت قبل الضغط).');
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('تعذر قراءة ملف الصورة.'));
      }
    };
    reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة.'));
    reader.readAsDataURL(file);
  });

  if (typeof document === 'undefined') return dataUrl;

  return new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const width = img.naturalWidth || img.width || maxDimension;
        const height = img.naturalHeight || img.height || maxDimension;
        const scale = Math.min(1, maxDimension / Math.max(width, height));
        const targetW = Math.max(1, Math.round(width * scale));
        const targetH = Math.max(1, Math.round(height * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);

        const webp = canvas.toDataURL('image/webp', quality);
        if (webp.startsWith('data:image/webp') && webp.length < 220_000) {
          resolve(webp);
          return;
        }
        const jpeg = canvas.toDataURL('image/jpeg', quality);
        resolve(jpeg.length < dataUrl.length ? jpeg : dataUrl);
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}
