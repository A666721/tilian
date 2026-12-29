// 云同步（WebDAV）基础单测：地址规范化 / 配置校验 / 文件地址
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeCloudUrl, normalizeCloudConfig, cloudFileUrl, DEFAULT_CLOUD_URL,
} from '../assets/js/sync-cloud.js';

test('云同步地址规范化：补全结尾斜杠、去掉查询串和锚点、默认 HTTPS', () => {
  assert.equal(normalizeCloudUrl('dav.jianguoyun.com/dav/tilian'), 'https://dav.jianguoyun.com/dav/tilian/');
  assert.equal(normalizeCloudUrl('https://dav.jianguoyun.com/dav/tilian?x=1#y'), 'https://dav.jianguoyun.com/dav/tilian/');
  assert.equal(normalizeCloudUrl('  https://dav.jianguoyun.com/dav/tilian/  '), 'https://dav.jianguoyun.com/dav/tilian/');
  assert.equal(normalizeCloudUrl('http://127.0.0.1:5199/dav/'), 'http://127.0.0.1:5199/dav/');
  assert.throws(() => normalizeCloudUrl('http://example.com/dav/'), /HTTPS/);
  assert.throws(() => normalizeCloudUrl('ftp://example.com/dav/'), /HTTPS/);
});

test('云同步配置校验：账号和应用密码必填', () => {
  assert.equal(normalizeCloudConfig({ url: DEFAULT_CLOUD_URL, username: 'a@b.com', password: 'x' }).url, DEFAULT_CLOUD_URL);
  assert.throws(() => normalizeCloudConfig({ url: '', username: 'a@b.com', password: 'x' }), /目录地址/);
  assert.throws(() => normalizeCloudConfig({ url: DEFAULT_CLOUD_URL, username: '', password: 'x' }), /账号/);
  assert.throws(() => normalizeCloudConfig({ url: DEFAULT_CLOUD_URL, username: 'a@b.com', password: '' }), /应用密码/);
});

test('云同步文件地址：目录后固定拼接 tilian-sync.json', () => {
  assert.equal(cloudFileUrl('https://dav.jianguoyun.com/dav/tilian/'), 'https://dav.jianguoyun.com/dav/tilian/tilian-sync.json');
  assert.equal(cloudFileUrl('https://dav.jianguoyun.com/dav/tilian'), 'https://dav.jianguoyun.com/dav/tilian/tilian-sync.json');
});
