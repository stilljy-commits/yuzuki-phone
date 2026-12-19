export const BAIBAI_IMAGE_ENABLED_KEY = 'phone-image-use-baibai';

const GALLERY_PREFIX = '柏宝绘_';
const VISUAL_FIELDS = {
    fandom: /\b(?:cosplay|official character|from the series)\b|cosplay|同人|扮演/i,
    sex: /\b(?:\d*girls?|\d*boys?|woman|man|female|male)\b|^(?:女|男)(?:性)?$|少女|少年|女性|男性|女孩|男孩/i,
    hair: /\b(?:hair|bangs|ponytail|braids?|bald)\b|头发|发型|发色|短发|长发|黑发|白发|银发|卷发|刘海|马尾|双辫|发髻/i,
    eyes: /\b(?:eyes?|irises?|heterochromia)\b|眼睛|眼眸|瞳色|瞳孔|异瞳|[黑蓝绿红紫金棕灰褐]瞳/i,
    skin: /\b(?:skin|complexion|tan skin|pale skin)\b|肤色|肌肤|皮肤|肤白|白皙|小麦色/i,
    body: /\b(?:petite|slender|muscular|curvy|athletic build|body type|body shape|tall stature|short stature|bust|figure)\b|身材|体型|高挑|娇小|纤细|肌肉|胸围|身高|\d+\s*cm\b/i,
    extra: /\b(?:freckles|scars?|tattoos?|glasses|beauty mark|distinctive features?)\b|雀斑|疤痕|泪痣|纹身|眼镜|标志特征/i,
    outfit: /\b(?:outfits?|attire|clothes|clothing|shirts?|t-shirts?|blouses?|jackets?|coats?|skirts?|dresses?|uniforms?|tracksuits?|sportswear|hoodies?|sweaters?|suits?|pants|trousers|jeans|pajamas|hats?|shoes|boots|swimwear|bikinis?|armor|aprons?)\b|穿搭|着装|衣着|服装|穿戴|套装|运动服|衬衫|外套|风衣|大衣|西装|裙|制服|卫衣|睡衣|牛仔裤|长裤|短裤|礼服|旗袍|泳衣|球鞋|靴/i
};
const PROFILE_LABELS = {
    fandom: /^(?:同人身份|角色出处|fandom)$/i,
    sex: /^(?:性别|性别身份|sex|gender)$/i,
    hair: /^(?:头发|发色|发型|发色与发型|hair)$/i,
    eyes: /^(?:眼睛|眼眸|瞳色|眼型|eyes)$/i,
    skin: /^(?:肤色|皮肤|skin)$/i,
    body: /^(?:体型|身材|身高|body)$/i,
    extra: /^(?:标志特征|标志性特征|显著特征|extra)$/i,
    outfit: /^(?:穿着|穿搭|着装|衣着|衣服|服装|服饰|穿衣风格|常穿服装|当前穿搭|outfit)$/i
};
const GENERAL_VISUAL_LABEL = /外貌|外形|容貌|相貌|样貌|五官|长相|形象特征|appearance/i;
const clean = value => String(value ?? '').trim();
const splitTags = value => clean(value).split(/[,，、;；。\n]+/).map(clean).filter(Boolean);
const joinTags = (...parts) => [...new Set(parts.flatMap(splitTags))].join(', ');
const normalizeName = value => clean(value).normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const splitNames = value => clean(value).split(/[、,，/|｜;；\n]+/).map(normalizeName).filter(Boolean);

export function getBaiBaiImageApi() {
    const api = globalThis.STBaiBaiImage;
    return api?.apiVersion === 1 && typeof api.generate === 'function' && typeof api.getBackendStatus === 'function' ? api : null;
}

export function getBaiBaiImageStatus(api = getBaiBaiImageApi()) {
    if (!api) return { configured: false, reason: '未检测到兼容的柏宝绘，请在同一个酒馆启用柏宝绘。' };
    try {
        return api.getBackendStatus() || { configured: false, reason: '无法读取柏宝绘的后端配置。' };
    } catch (error) {
        return { configured: false, reason: clean(error?.message) || '无法读取柏宝绘的后端配置。' };
    }
}

function matchCharacter(contact, library) {
    const primary = splitNames(contact.realName);
    const aliases = [contact.name, contact.nickname, contact.remark, ...(Array.isArray(contact.aliases) ? contact.aliases : [contact.aliases])]
        .flatMap(splitNames);
    for (const names of [primary, aliases]) {
        const matches = library.filter(entry => names.includes(normalizeName(entry?.name)));
        if (matches.length) return matches.length === 1 ? matches[0] : null;
    }
    return null;
}

function visualFields(value) {
    const words = value.replace(/_/g, ' ');
    return Object.keys(VISUAL_FIELDS).filter(field => VISUAL_FIELDS[field].test(words));
}

function mergeCharacterTags(contact, supplement, scene = '') {
    const tags = [];
    const occupied = new Set(visualFields(scene));
    const localFields = source => {
        const fields = new Set();
        for (const { value, field } of source) {
            const keys = [...new Set([...(field ? [field] : []), ...visualFields(value)])];
            // A field can have several tags at the same priority (e.g. black hair + bangs).
            if (keys.some(key => occupied.has(key))) continue;
            tags.push(value);
            keys.forEach(key => fields.add(key));
        }
        fields.forEach(key => occupied.add(key));
    };

    localFields(splitTags(contact.naiPromptTags || contact.imageTags).map(value => ({ value })));
    const profileFields = Array.isArray(contact.detailedProfile?.fields) ? contact.detailedProfile.fields : [];
    localFields(profileFields.flatMap(({ label, value }) => {
        const field = Object.keys(PROFILE_LABELS).find(key => PROFILE_LABELS[key].test(clean(label)));
        if (field) return splitTags(value).map(part => {
            // Preserve the meaning of short values such as “眼睛：琥珀色”.
            const value = !visualFields(part).includes(field) && /[\u3400-\u9fff]/u.test(part) ? `${label}为${part}` : part;
            return { value, field };
        });
        if (GENERAL_VISUAL_LABEL.test(clean(label))) {
            return splitTags(value).filter(part => visualFields(part).length).map(part => ({ value: part }));
        }
        return [];
    }));
    const gender = clean(contact.gender).toLowerCase();
    if (gender === 'female' || gender === 'male') {
        localFields([{ field: 'sex', value: gender === 'female' ? '1girl' : '1boy' }]);
    }

    const suppliedFields = Object.keys(VISUAL_FIELDS)
        .map(field => ({ field, value: clean(supplement?.fields?.[field]) }))
        .filter(({ value }) => value);
    if (suppliedFields.length) {
        localFields(suppliedFields);
    } else {
        // Older BaiBai records only contain a raw tag string. Reuse only identifiable visual details.
        localFields(splitTags(supplement?.tag).filter(value => visualFields(value).length).map(value => ({ value })));
    }
    return joinTags(tags.join(', '));
}

export async function generateWithBaiBai(options, size, translatePrompt) {
    const api = getBaiBaiImageApi();
    const status = getBaiBaiImageStatus(api);
    if (!status.configured) throw new Error(status.reason || '柏宝绘的生图后端尚未配置。');
    options.signal?.throwIfAborted?.();

    const contacts = Array.isArray(options.baibaiCharacters) ? options.baibaiCharacters.filter(Boolean) : [];
    const originalPrompt = clean(options.prompt);
    const scenePrompt = clean(options.baibaiScenePrompt) || originalPrompt;
    const nl = clean(options.nl);
    const scene = [scenePrompt, nl].filter(Boolean).join('\n');
    const request = {
        size: Number(options.width || size.width) > Number(options.height || size.height) ? 'landscape' : 'portrait',
        save: false
    };

    let prompt = originalPrompt;
    let visualDetails = originalPrompt === scenePrompt ? '' : originalPrompt;
    if (contacts.length > 0 && (contacts.length === 1 || status.supportsCharacters)) {
        let library = [];
        try {
            const lookup = Number.isInteger(options.baibaiFloor) && options.baibaiFloor >= 0 ? { floor: options.baibaiFloor } : undefined;
            const response = await api.getCharacters?.(lookup);
            if (Array.isArray(response?.characters)) library = response.characters;
        } catch (error) {
            console.warn('[柏宝绘] 角色库读取失败，本次使用柚月的人物资料。', error);
        }
        const characters = contacts.map(contact => ({
            name: clean(contact.realName || contact.name || contact.nickname) || '角色',
            tag: mergeCharacterTags(contact, matchCharacter(contact, library), scene)
        }));
        if (characters.length === 1) {
            visualDetails = characters[0].tag;
            prompt = [visualDetails, scenePrompt].filter(Boolean).join(', ');
        } else {
            prompt = scenePrompt;
            request.characters = await Promise.all(characters.filter(character => character.tag).map(async character => ({
                ...character,
                tag: await translatePrompt(character.tag, options.app)
            })));
            if (!request.characters.length) delete request.characters;
        }
    }
    if (!prompt) throw new Error('没有可用于柏宝绘生图的提示词。');
    request.prompt = await translatePrompt(prompt, options.app);
    // ComfyUI workflows may use the natural-language slot instead of tags.
    if (nl) request.nl = visualDetails ? `${nl}\n人物细节：${visualDetails}` : nl;
    const negative = clean(options.additionalNegativePrompt || options.negativePrompt);
    if (negative && status.backend === 'comfyui') request.negative = negative;
    options.signal?.throwIfAborted?.();
    let result;
    try {
        result = await api.generate(request, { signal: options.signal });
    } catch (error) {
        if (error?.code === 'aborted') throw new DOMException('生图任务已取消', 'AbortError');
        throw error;
    }
    options.signal?.throwIfAborted?.();
    const imageData = clean(result?.dataUrl);
    if (!/^data:image\/[a-z0-9.+-]+;base64,/i.test(imageData)) throw new Error('柏宝绘没有返回可用的图片。');
    return { imageUrl: imageData, imageData, provider: 'baibai', model: status.model || '', mediaType: 'image', seed: result.seed };
}

function isSafeSegment(value) {
    return typeof value === 'string' && value.trim() && !/[/\\\u0000-\u001f\u007f]/.test(value)
        && value !== '.' && value !== '..';
}

function isGalleryFolder(value) {
    return isSafeSegment(value) && value.startsWith(GALLERY_PREFIX) && value.length > GALLERY_PREFIX.length && value !== '柏宝绘_画师串';
}

async function readGalleryList(endpoint, body, signal) {
    const context = globalThis.SillyTavern?.getContext?.();
    if (typeof context?.getRequestHeaders !== 'function') throw new Error('酒馆相册接口尚未就绪。');
    const response = await fetch(endpoint, {
        method: 'POST',
        headers: context.getRequestHeaders(),
        body: JSON.stringify(body),
        signal
    });
    if (!response.ok) throw new Error(`读取柏宝绘相册失败（${response.status}）。`);
    const entries = await response.json();
    if (!Array.isArray(entries)) throw new Error('酒馆相册接口返回的数据格式有误。');
    return entries;
}

export async function getBaiBaiGalleryFolders(contact = {}, signal) {
    const folders = await readGalleryList('/api/images/folders', {}, signal);
    const names = [contact.realName, contact.name, contact.nickname, contact.remark].flatMap(splitNames);
    return [...new Set(folders.filter(isGalleryFolder))].map(key => ({
        key,
        label: key.slice(GALLERY_PREFIX.length)
    })).sort((a, b) => Number(names.includes(normalizeName(b.label))) - Number(names.includes(normalizeName(a.label)))
        || a.label.localeCompare(b.label, 'zh-CN'));
}

export async function getBaiBaiGalleryImages(folder, signal) {
    if (!isGalleryFolder(folder)) throw new Error('柏宝绘相册目录无效。');
    const files = await readGalleryList('/api/images/list', { folder, sortField: 'date', sortOrder: 'desc' }, signal);
    return [...new Set(files)].filter(file => isSafeSegment(file) && /\.(?:apng|avif|bmp|gif|jpe?g|png|webp)$/i.test(file)).map(filename => {
        const path = `/user/images/${encodeURIComponent(folder)}/${encodeURIComponent(filename)}`;
        return { path, src: path, filename, sourceKey: 'baibai' };
    });
}
