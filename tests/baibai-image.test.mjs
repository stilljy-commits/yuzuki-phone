import assert from 'node:assert/strict';
import test from 'node:test';
import { AlbumImagePicker } from '../apps/album/album-image-picker.js';
import { ImageCropper } from '../apps/settings/image-cropper.js?v=20261204-integration171';
import { ContactsView } from '../apps/wechat/contacts-view.js';
import { BAIBAI_IMAGE_ENABLED_KEY, getBaiBaiGalleryFolders, getBaiBaiGalleryImages } from '../config/baibai-image.js';
import { ImageGenerationManager } from '../config/image-generation-manager.js';
import { createPublicImageAPI } from '../config/public-image-api.js';

const PNG = 'data:image/png;base64,aW1hZ2U=';

function setup(t, { library = [], backend = 'nai', supportsCharacters = true, configured = true } = {}) {
    const values = new Map([['phone-image-enabled', true], [BAIBAI_IMAGE_ENABLED_KEY, true]]);
    const manager = new ImageGenerationManager({ get: key => values.get(key) });
    const calls = [];
    const lookups = [];
    const api = {
        apiVersion: 1,
        getBackendStatus: () => ({ configured, backend, supportsCharacters, model: '柏宝绘模型', reason: '未配置' }),
        getCharacters: options => {
            lookups.push(options);
            return { characters: library };
        },
        async generate(request, options) {
            calls.push({ request, options });
            return { dataUrl: PNG, seed: 42 };
        }
    };
    t.mock.method(globalThis, 'fetch', async () => assert.fail('image generation must use the selected provider'));
    const oldApi = globalThis.STBaiBaiImage;
    globalThis.STBaiBaiImage = api;
    t.after(() => {
        if (oldApi === undefined) delete globalThis.STBaiBaiImage;
        else globalThis.STBaiBaiImage = oldApi;
    });
    return { manager, values, api, calls, lookups };
}

test('personal photos use current clothing, local tags and profile, then only matching missing fields', async t => {
    const { manager, values, calls, lookups } = setup(t, {
        library: [
            { name: '小周', fields: { eyes: 'purple eyes' } },
            { name: '周宁', tag: 'white hair, purple eyes, gown', fields: { hair: 'white hair', eyes: 'purple eyes', skin: 'pale skin', outfit: 'evening gown' } }
        ]
    });
    values.set('phone-image-wechat-width', 1216);
    values.set('phone-image-wechat-height', 832);
    const result = await manager.generate({
        app: 'wechat',
        prompt: 'short black hair, park, sportswear',
        baibaiScenePrompt: 'park, sportswear',
        baibaiCharacters: [{
            realName: '周宁', name: '小周', gender: 'female', naiPromptTags: 'short_black_hair, bangs, red jacket',
            detailedProfile: { fields: [{ label: '瞳色', value: 'brown eyes' }, { label: '职业', value: 'detective' }] }
        }],
        baibaiFloor: 7,
        nl: '周宁穿着运动服在公园里。',
        seed: 55,
        novelAIReferences: [{ image: 'must not be sent' }]
    });
    assert.deepEqual(lookups, [{ floor: 7 }]);
    assert.deepEqual(calls[0].request, {
        prompt: 'short_black_hair, bangs, brown eyes, 1girl, pale skin, park, sportswear',
        nl: '周宁穿着运动服在公园里。\n人物细节：short_black_hair, bangs, brown eyes, 1girl, pale skin',
        save: false, size: 'landscape'
    });
    assert.equal(result.imageUrl, PNG);
    assert.equal(result.provider, 'baibai');
    assert.equal(result.seed, 42);
});

test('name matching allows unique nicknames, skips ambiguous or missing records and keeps local appearance', async t => {
    const { manager, calls } = setup(t, {
        library: [
            { name: '朋友', fields: { hair: 'light blue hair' } },
            { name: 'A', fields: { hair: 'purple hair' } },
            { name: 'B', fields: { hair: 'brown hair' } }
        ]
    });
    for (const contact of [{ name: '朋友' }, { realName: 'A、B', name: '朋友' }, { name: '无档案' }]) {
        await manager.generate({
            prompt: 'sunset', baibaiCharacters: [{ ...contact, naiPromptTags: 'golden eyes' }]
        });
    }
    assert.deepEqual(calls.map(({ request }) => request.prompt), [
        'golden eyes, light blue hair, sunset', 'golden eyes, sunset', 'golden eyes, sunset'
    ]);
});

test('supported backends send distinct role prompts, and ComfyUI keeps the original multi-role prompt', async t => {
    const { manager, api, calls, lookups } = setup(t, {
        library: [{ name: 'A', fields: { outfit: 'leather jacket' } }, { name: 'B', tag: 'blue eyes, abandoned building' }]
    });
    const options = {
        prompt: 'black hair, red hair, 2girls, street',
        baibaiScenePrompt: '2girls, street',
        baibaiCharacters: [{ name: 'A', naiPromptTags: 'black hair' }, { name: 'B', naiPromptTags: 'red hair' }],
        additionalNegativePrompt: 'blur'
    };
    await manager.generate(options);
    assert.equal(calls[0].request.prompt, '2girls, street');
    assert.deepEqual(calls[0].request.characters, [
        { name: 'A', tag: 'black hair, leather jacket' },
        { name: 'B', tag: 'red hair, blue eyes' }
    ]);
    assert.equal(calls[0].request.negative, undefined);

    api.getBackendStatus = () => ({ configured: true, backend: 'comfyui', supportsCharacters: false });
    await manager.generate(options);
    assert.equal(lookups.length, 1);
    assert.equal(calls[1].request.prompt, options.prompt);
    assert.equal(calls[1].request.characters, undefined);
    assert.equal(calls[1].request.negative, 'blur');
});

test('the switch is opt-in, explicit routes retain their provider, and BaiBai configuration errors stay on that route', async t => {
    const { manager, api, calls, values } = setup(t, { configured: false });
    const publicApi = createPublicImageAPI(() => manager, async url => {
        assert.equal(url, PNG);
        return new Response(new Blob(['image'], { type: 'image/png' }));
    });
    assert.equal(publicApi.getStatus().code, 'NOT_CONFIGURED');
    await assert.rejects(manager.generate({ prompt: 'beach' }), /未配置/);
    assert.equal(manager.resolveProvider({ provider: 'comfyui' }), 'comfyui');
    values.delete(BAIBAI_IMAGE_ENABLED_KEY);
    assert.equal(manager.resolveProvider(), 'novelai');
    await assert.rejects(manager.generate({ prompt: 'beach' }), /API Key/);
    values.set(BAIBAI_IMAGE_ENABLED_KEY, true);
    values.set('phone-image-enabled', false);
    await assert.rejects(manager.generate({ prompt: 'beach' }), /生图功能未启用/);
    assert.equal(calls.length, 0);
    values.set('phone-image-enabled', true);
    api.getBackendStatus = () => ({ configured: true, backend: 'nai', model: 'NAI' });
    assert.equal(publicApi.getStatus().ready, true);
    assert.equal((await publicApi.generate({ prompt: 'beach' })).provider, 'baibai');
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(manager.generate({ prompt: 'beach', signal: controller.signal }), { name: 'AbortError' });
    assert.equal(calls.length, 1);
});

test('the avatar picker reads only listed BaiBai gallery folders and safely displays their photos', async t => {
    const oldTavern = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => ({ getRequestHeaders: () => ({ 'Content-Type': 'application/json' }) }) };
    t.after(() => {
        if (oldTavern === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = oldTavern;
    });
    const paths = [];
    t.mock.method(globalThis, 'fetch', async (path, init) => {
        paths.push([path, JSON.parse(init.body)]);
        return Response.json(path.endsWith('/folders')
            ? ['背景', '柏宝绘_画师串', '柏宝绘_安妮', '柏宝绘_周宁', '柏宝绘_../../etc']
            : ['图 1#?.png', 'metadata.json', '../other.png', '图 1#?.png']);
    });
    const contact = { realName: '周宁' };
    const folders = await getBaiBaiGalleryFolders(contact);
    assert.deepEqual(folders.map(folder => folder.label), ['周宁', '安妮']);
    await assert.rejects(getBaiBaiGalleryImages('柏宝绘_画师串'), /目录无效/);

    const picker = new AlbumImagePicker();
    const mount = { isConnected: true };
    picker._getMount = () => mount;
    picker._chooseBaiBaiFolder = async choices => choices[0];
    picker.chooseImage = ({ group }) => group.images[0];
    const image = await picker.chooseBaiBaiImage(contact);
    assert.equal(image.path, '/user/images/%E6%9F%8F%E5%AE%9D%E7%BB%98_%E5%91%A8%E5%AE%81/%E5%9B%BE%201%23%3F.png');
    assert.deepEqual(paths, [
        ['/api/images/folders', {}],
        ['/api/images/folders', {}],
        ['/api/images/list', { folder: '柏宝绘_周宁', sortField: 'date', sortOrder: 'desc' }]
    ]);
});

test('the avatar source exposes BaiBai only where requested and shows all photos in the chosen folder', async () => {
    const picker = new AlbumImagePicker();
    const overlay = { addEventListener() {}, querySelector: () => null };
    picker.loadCSS = () => {};
    picker._open = async render => { render(overlay); return null; };

    await picker.chooseSource();
    assert.doesNotMatch(overlay.innerHTML, /data-image-source="baibai"/);
    await picker.chooseSource({ allowBaiBai: true, allowAlbum: false });
    assert.match(overlay.innerHTML, /data-image-source="baibai"/);
    assert.match(overlay.innerHTML, /data-image-source="device"/);
    assert.doesNotMatch(overlay.innerHTML, /data-image-source="album"/);

    const images = Array.from({ length: 6 }, (_, index) => {
        const filename = `${index}.png`;
        return { filename, src: `/user/images/${filename}`, sourceKey: 'baibai' };
    });
    await picker.chooseImage({ group: { key: 'baibai', label: '好友 <头像>', images } });
    assert.match(overlay.innerHTML, /好友 &lt;头像&gt;/);
    assert.match(overlay.innerHTML, /album-image-picker-grid is-portrait/);
    assert.equal((overlay.innerHTML.match(/data-album-image-index=/g) || []).length, 6);
});

test('BaiBai remembers successfully used photos and their folders across picker instances', async t => {
    const oldTavern = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => ({ getRequestHeaders: () => ({ 'Content-Type': 'application/json' }) }) };
    t.after(() => {
        if (oldTavern === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = oldTavern;
    });
    t.mock.method(globalThis, 'fetch', async (endpoint, init) => {
        if (endpoint.endsWith('/folders')) return Response.json(['柏宝绘_甲', '柏宝绘_乙']);
        assert.deepEqual(JSON.parse(init.body), { folder: '柏宝绘_乙', sortField: 'date', sortOrder: 'desc' });
        return Response.json(['newest.png', 'newer.png', 'used.png']);
    });
    const stored = new Map();
    const storage = { get: key => stored.get(key), set: async (key, value) => stored.set(key, value) };
    const usedCopy = { path: `/user/images/${encodeURIComponent('柏宝绘_乙')}/used.png`, sourceKey: 'baibai' };
    await new AlbumImagePicker(null, storage).rememberBaiBaiImageUse(usedCopy);
    const reopened = new AlbumImagePicker(null, storage);
    const mount = { isConnected: true };
    reopened._getMount = () => mount;
    reopened._chooseBaiBaiFolder = async folders => {
        assert.deepEqual(folders.map(folder => folder.label), ['乙', '甲']);
        return folders[0];
    };
    reopened.chooseImage = ({ group }) => group.images;
    const images = await reopened.chooseBaiBaiImage({ realName: '甲' });
    assert.deepEqual(images.map(image => image.filename), ['used.png', 'newest.png', 'newer.png']);
});

test('changing an avatar from the contact view crops and syncs it before marking the gallery image used', async t => {
    const calls = [];
    const oldWindow = globalThis.window;
    globalThis.window = { VirtualPhone: { imageManager: {
        async uploadDataUrl(dataUrl, target) {
            calls.push(['upload', dataUrl, target]);
            return '/backgrounds/new.png';
        },
        async deleteManagedBackgroundByPath(path) { calls.push(['cleanup', path]); }
    } } };
    t.after(() => {
        if (oldWindow === undefined) delete globalThis.window;
        else globalThis.window = oldWindow;
    });
    const contact = { id: 'a', name: '甲', avatar: '/backgrounds/old.png' };
    const chat = { avatar: contact.avatar };
    const wechatData = {
        getContact: () => contact,
        getChatByContactId: () => chat,
        syncContactAvatar(id, avatar) {
            assert.equal(id, contact.id);
            calls.push(['sync', avatar]);
            contact.avatar = chat.avatar = avatar;
            return true;
        }
    };
    const picker = {
        chooseSource: async options => options.allowBaiBai && 'baibai',
        chooseBaiBaiImage: async () => ({ path: '/user/images/photo.png', sourceKey: 'baibai' }),
        rememberBaiBaiImageUse: async image => calls.push(['recent', image.path])
    };
    const view = new ContactsView({ wechatData, phoneShell: { showNotification() {} }, renderAvatar: avatar => avatar });
    view._getAlbumImagePicker = () => picker;
    t.mock.method(ImageCropper.prototype, 'openUrl', async path => {
        calls.push(['crop', path]);
        return PNG;
    });
    const button = { isConnected: true, addEventListener(_event, handler) { this.click = handler; } };
    const input = { addEventListener() {} };
    const preview = {};
    view._bindContactAvatarChange({ button, input, preview, contact, isCurrent: () => true });
    await button.click();
    assert.deepEqual(calls, [
        ['crop', '/user/images/photo.png'],
        ['upload', PNG, 'contact_avatar'],
        ['sync', '/backgrounds/new.png'],
        ['cleanup', '/backgrounds/old.png'],
        ['recent', '/user/images/photo.png']
    ]);
    assert.equal(preview.innerHTML, chat.avatar);
    assert.equal(button.disabled, false);
});
