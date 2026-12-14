import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateContent } from './validate-content.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const draftRoot = path.join(root, 'drafts');
const sermonsPath = path.join(root, 'content', 'sermons.json');
const bulletinsPath = path.join(root, 'content', 'bulletins.json');
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const APPROVAL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:/;
const isText = (value) => typeof value === 'string' && value.trim().length > 0;
const clone = (value) => JSON.parse(JSON.stringify(value));
const youtubeIdFromUrl = (value) => {
  if (!isText(value)) return null;
  try {
    const url = new URL(value);
    let id = null;
    if (url.hostname === 'youtu.be') id = url.pathname.slice(1);
    if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname) && url.pathname === '/watch') id = url.searchParams.get('v');
    return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? id : null;
  } catch {
    return null;
  }
};

const approvalErrors = (draft) => {
  const errors = [];
  if (draft?.draftStatus !== 'APPROVED') errors.push('draftStatus must be APPROVED');
  if (draft?.approval?.approved !== true) errors.push('approval.approved must be true');
  if (!isText(draft?.approval?.approvedBy)) errors.push('approval.approvedBy is required');
  if (!isText(draft?.approval?.approvedAt) || !APPROVAL_DATE_PATTERN.test(draft.approval.approvedAt)) errors.push('approval.approvedAt must be an ISO timestamp');
  if (draft?.approval?.publicStatus !== 'published') errors.push('approval.publicStatus must be published');
  if (draft?.approval?.approvalStatus !== 'approved') errors.push('approval.approvalStatus must be approved');
  if (draft?.draftStatus === 'REVIEW_REQUIRED') errors.push('REVIEW_REQUIRED draft cannot be registered');
  return errors;
};

const requiredPublicFields = (draft, scope = 'both') => {
  const errors = [];
  const sermon = draft?.publicFields?.sermon;
  const bulletin = draft?.publicFields?.bulletin;
  if (scope === 'sermon') {
    for (const field of ['id', 'slug', 'date', 'title', 'scripture', 'preacher']) if (!isText(sermon?.[field])) errors.push(`publicFields.sermon.${field} is required`);
    if (sermon?.date && !DATE_PATTERN.test(sermon.date)) errors.push('publicFields.sermon.date is invalid');
    return errors;
  }
  if (scope !== 'bulletin') {
    for (const field of ['id', 'slug', 'date', 'title', 'scripture', 'preacher']) if (!isText(sermon?.[field])) errors.push(`publicFields.sermon.${field} is required`);
  }
  for (const field of ['id', 'slug', 'date', 'issueNumber', 'title', 'description', 'relatedSermonId']) if (!isText(bulletin?.[field])) errors.push(`publicFields.bulletin.${field} is required`);
  if (scope !== 'bulletin' && sermon?.date && !DATE_PATTERN.test(sermon.date)) errors.push('publicFields.sermon.date is invalid');
  if (bulletin?.date && !DATE_PATTERN.test(bulletin.date)) errors.push('publicFields.bulletin.date is invalid');
  if (scope === 'both' && sermon?.date && bulletin?.date && sermon.date !== bulletin.date) errors.push('sermon and bulletin dates must match');
  if (scope === 'both' && sermon?.id && bulletin?.relatedSermonId && sermon.id !== bulletin.relatedSermonId) errors.push('bulletin must link to the registered sermon');
  return errors;
};

const optionalApprovalErrors = (draft, scope = 'both') => {
  const errors = [];
  if (scope === 'sermon') return errors;
  const bulletin = draft?.publicFields?.bulletin;
  for (const field of ['monthlyTheme', 'featuredChurchNews']) {
    const item = bulletin?.[field];
    if (item && (item.publicStatus !== 'published' || item.approvalStatus !== 'approved')) errors.push(`publicFields.bulletin.${field} must be approved`);
  }
  for (const field of ['worshipSchedule', 'churchNews']) {
    const items = bulletin?.[field];
    if (!Array.isArray(items)) continue;
    for (const [index, item] of items.entries()) if (item.publicStatus !== 'published' || item.approvalStatus !== 'approved') errors.push(`publicFields.bulletin.${field}[${index}] must be approved`);
  }
  for (const field of ['worshipOrder', 'prayerTopics', 'faithGuide']) {
    const section = bulletin?.[field];
    if (!section) continue;
    if (section.publicStatus !== 'published' || section.approvalStatus !== 'approved') errors.push(`publicFields.bulletin.${field} must be approved`);
    if (!Array.isArray(section.items)) continue;
    for (const [index, item] of section.items.entries()) if (item.publicStatus !== 'published' || item.approvalStatus !== 'approved') errors.push(`publicFields.bulletin.${field}.items[${index}] must be approved`);
  }
  return errors;
};

const publicSermon = (draft) => {
  const sourceSermon = draft.publicFields.sermon;
  return {
    id: sourceSermon.id,
    slug: sourceSermon.slug,
    date: sourceSermon.date,
    title: sourceSermon.title,
    scripture: sourceSermon.scripture,
    preacher: sourceSermon.preacher,
    summary: sourceSermon.summary ?? null,
    ...(sourceSermon.fullText ? { fullText: sourceSermon.fullText } : {}),
    youtubeUrl: sourceSermon.youtubeUrl ?? null,
    thumbnail: sourceSermon.thumbnail ?? null,
    publicStatus: 'published',
    approvalStatus: 'approved',
    updatedAt: draft.approval.approvedAt.slice(0, 10)
  };
};

const publicOnly = (draft) => {
  const sourceBulletin = draft.publicFields.bulletin;
  const sermon = publicSermon(draft);
  const bulletin = {
    id: sourceBulletin.id,
    slug: sourceBulletin.slug,
    date: sourceBulletin.date,
    issueNumber: sourceBulletin.issueNumber,
    title: sourceBulletin.title,
    description: sourceBulletin.description,
    publicFile: sourceBulletin.publicFile ?? null,
    relatedSermonId: sourceBulletin.relatedSermonId,
    privacyReview: 'approved-for-publication',
    publicStatus: 'published',
    approvalStatus: 'approved',
    archiveStatus: 'current',
    updatedAt: draft.approval.approvedAt.slice(0, 10)
  };
  if (sourceBulletin.monthlyTheme) bulletin.monthlyTheme = {
    month: sourceBulletin.monthlyTheme.month,
    title: sourceBulletin.monthlyTheme.title,
    publicStatus: 'published',
    approvalStatus: 'approved'
  };
  if (sourceBulletin.featuredChurchNews) bulletin.featuredChurchNews = {
    title: sourceBulletin.featuredChurchNews.title,
    description: sourceBulletin.featuredChurchNews.description,
    publicStatus: 'published',
    approvalStatus: 'approved'
  };
  if (Array.isArray(sourceBulletin.worshipSchedule)) bulletin.worshipSchedule = sourceBulletin.worshipSchedule.map((item) => ({
    date: item.date,
    prayer: item.prayer,
    specialSong: item.specialSong,
    publicStatus: 'published',
    approvalStatus: 'approved'
  }));
  if (Array.isArray(sourceBulletin.churchNews)) bulletin.churchNews = sourceBulletin.churchNews.map((item) => ({
    title: item.title,
    description: item.description,
    publicStatus: 'published',
    approvalStatus: 'approved'
  }));
  for (const [field, itemFields] of Object.entries({
    worshipOrder: ['label', 'content', 'response'],
    prayerTopics: ['title', 'description'],
    faithGuide: ['title', 'description']
  })) {
    const sourceSection = sourceBulletin[field];
    if (!sourceSection || !Array.isArray(sourceSection.items)) continue;
    bulletin[field] = {
      items: sourceSection.items.map((item) => {
        const publicItem = {};
        for (const itemField of itemFields) if (item[itemField] !== undefined) publicItem[itemField] = item[itemField];
        publicItem.publicStatus = 'published';
        publicItem.approvalStatus = 'approved';
        return publicItem;
      }),
      publicStatus: 'published',
      approvalStatus: 'approved'
    };
  }
  const webEdition = approvedWebEdition(draft);
  if (webEdition) bulletin.webEdition = webEdition;
  return { sermon, bulletin };
};

const PUBLIC_WEB_SECTION_FIELDS = new Set([
  'id', 'sourcePage', 'sourceOrder', 'type', 'title', 'subtitle', 'churchName',
  'issueNumber', 'establishedDate', 'date', 'columns', 'rows', 'items',
  'paragraphs', 'subsections', 'facts', 'leadingMarker', 'footnote', 'text',
  'reference', 'conclusion', 'proclamation', 'verse', 'verseReference'
]);

const approvedWebEdition = (draft) => {
  const source = draft.publicFields.bulletin.webEdition;
  if (!source || !Array.isArray(source.sections) || source.sections.length === 0) return null;
  return {
    publicStatus: 'published',
    approvalStatus: 'approved',
    sections: source.sections.map((section) => {
      const publicSection = {};
      for (const [key, value] of Object.entries(section)) {
        if (PUBLIC_WEB_SECTION_FIELDS.has(key)) publicSection[key] = value;
      }
      publicSection.publicStatus = 'published';
      publicSection.approvalStatus = 'approved';
      return publicSection;
    })
  };
};

const webEditionApprovalErrors = (draft) => {
  const errors = [];
  const edition = draft?.publicFields?.bulletin?.webEdition;
  const sections = edition?.sections;
  const approvedIds = draft?.approval?.approvedSectionIds;
  if (!Array.isArray(sections) || sections.length === 0) return ['publicFields.bulletin.webEdition.sections is required'];
  if (!Array.isArray(approvedIds)) return ['approval.approvedSectionIds is required for webEdition registration'];
  const sectionIds = sections.map((section) => section?.id);
  if (sectionIds.some((id) => !isText(id)) || new Set(sectionIds).size !== sectionIds.length) errors.push('webEdition section IDs must be present and unique');
  if (approvedIds.length !== sectionIds.length || new Set(approvedIds).size !== approvedIds.length || sectionIds.some((id) => !approvedIds.includes(id))) {
    errors.push('approval.approvedSectionIds must exactly match the webEdition section IDs');
  }
  for (const [index, section] of sections.entries()) {
    if (!Number.isInteger(section.sourcePage) || !Number.isInteger(section.sourceOrder)) errors.push(`webEdition section ${index} is missing source position`);
  }
  return errors;
};

export const publicBulletinOnly = (draft) => {
  const source = draft.publicFields.bulletin;
  const bulletin = {
    id: source.id,
    slug: source.slug,
    date: source.date,
    issueNumber: source.issueNumber,
    title: source.title,
    description: source.description,
    publicFile: source.publicFile ?? null,
    relatedSermonId: source.relatedSermonId,
    privacyReview: 'approved-for-publication',
    publicStatus: 'published',
    approvalStatus: 'approved',
    archiveStatus: 'current',
    updatedAt: draft.approval.approvedAt.slice(0, 10),
    webEdition: approvedWebEdition(draft)
  };
  return bulletin;
};

const internalLeakErrors = (draft, publicOnlyData) => {
  const errors = [];
  const serialized = JSON.stringify(publicOnlyData);
  if (/REFERENCE[\\/]/i.test(serialized)) errors.push('public registration contains REFERENCE path');
  if (/sourceReference|privateNotes|rawText|childrenNames|attendees|personalNames|evidence|uncertainFields|conflicts/i.test(serialized)) errors.push('public registration contains internal draft fields');
  if (draft.publicFields.sermon?.youtubeUrl && !youtubeIdFromUrl(draft.publicFields.sermon.youtubeUrl)) errors.push('invalid YouTube URL must not be registered');
  return errors;
};

export const prepareApprovedRegistration = ({ draft, sermons, bulletins }) => {
  const errors = [...approvalErrors(draft), ...requiredPublicFields(draft, 'both'), ...optionalApprovalErrors(draft, 'both')];
  if (errors.length) return { errors, data: null };
  const data = publicOnly(draft);
  errors.push(...internalLeakErrors(draft, data));
  const validationErrors = validateContent({ sermons: [...sermons, data.sermon], bulletins: [...bulletins, data.bulletin] });
  errors.push(...validationErrors);
  return { errors, data: errors.length ? null : { sermons: [...sermons, data.sermon], bulletins: [...bulletins, data.bulletin] } };
};

export const prepareApprovedSermonRegistration = ({ draft, sermons, bulletins }) => {
  const errors = [...approvalErrors(draft), ...requiredPublicFields(draft, 'sermon'), ...optionalApprovalErrors(draft, 'sermon')];
  if (errors.length) return { errors, data: null };
  const data = publicSermon(draft);
  errors.push(...internalLeakErrors(draft, { sermon: data }));
  const validationErrors = validateContent({ sermons: [...sermons, data], bulletins });
  errors.push(...validationErrors);
  return { errors, data: errors.length ? null : { sermons: [...sermons, data], bulletins } };
};

export const prepareApprovedBulletinRegistration = ({ draft, sermons, bulletins }) => {
  const errors = [
    ...approvalErrors(draft),
    ...requiredPublicFields(draft, 'bulletin'),
    ...optionalApprovalErrors(draft, 'bulletin'),
    ...webEditionApprovalErrors(draft)
  ];
  if (errors.length) return { errors, data: null };
  const bulletin = publicBulletinOnly(draft);
  const linkedSermon = sermons.find((sermon) => sermon.id === bulletin.relatedSermonId);
  if (!linkedSermon) errors.push(`bulletin related sermon not found: ${bulletin.relatedSermonId}`);
  else {
    if (linkedSermon.date !== bulletin.date) errors.push('bulletin date must match its related sermon date');
    if (linkedSermon.publicStatus !== 'published' || linkedSermon.approvalStatus !== 'approved') errors.push('bulletin must link to a published and approved sermon');
  }
  errors.push(...internalLeakErrors(draft, { bulletin }));
  const validationErrors = validateContent({ sermons, bulletins: [...bulletins, bulletin] });
  errors.push(...validationErrors);
  return { errors, data: errors.length ? null : { sermons, bulletins: [...bulletins, bulletin] } };
};

const safeUnlink = async (file) => {
  try { await unlink(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
};

export const writeContentFiles = async ({ sermons, bulletins, sermonsFile = sermonsPath, bulletinsFile = bulletinsPath }) => {
  const token = randomUUID();
  const sermonTemp = `${sermonsFile}.${token}.tmp`;
  const bulletinTemp = `${bulletinsFile}.${token}.tmp`;
  const sermonBackup = `${sermonsFile}.${token}.bak`;
  const bulletinBackup = `${bulletinsFile}.${token}.bak`;
  let sermonBackedUp = false;
  let bulletinBackedUp = false;
  let sermonInstalled = false;
  let bulletinInstalled = false;
  await mkdir(path.dirname(sermonsFile), { recursive: true });
  try {
    await writeFile(sermonTemp, `${JSON.stringify(sermons, null, 2)}\n`, 'utf8');
    await writeFile(bulletinTemp, `${JSON.stringify(bulletins, null, 2)}\n`, 'utf8');
    await rename(sermonsFile, sermonBackup); sermonBackedUp = true;
    await rename(bulletinsFile, bulletinBackup); bulletinBackedUp = true;
    await rename(sermonTemp, sermonsFile); sermonInstalled = true;
    await rename(bulletinTemp, bulletinsFile); bulletinInstalled = true;
    await safeUnlink(sermonBackup);
    await safeUnlink(bulletinBackup);
  } catch (error) {
    if (sermonInstalled) await safeUnlink(sermonsFile);
    if (bulletinInstalled) await safeUnlink(bulletinsFile);
    if (sermonBackedUp) await rename(sermonBackup, sermonsFile);
    if (bulletinBackedUp) await rename(bulletinBackup, bulletinsFile);
    await safeUnlink(sermonTemp);
    await safeUnlink(bulletinTemp);
    throw error;
  }
};

export const writeSermonFile = async ({ sermons, sermonsFile = sermonsPath }) => {
  const token = randomUUID();
  const sermonTemp = `${sermonsFile}.${token}.tmp`;
  const sermonBackup = `${sermonsFile}.${token}.bak`;
  let sermonBackedUp = false;
  let sermonInstalled = false;
  await mkdir(path.dirname(sermonsFile), { recursive: true });
  try {
    await writeFile(sermonTemp, `${JSON.stringify(sermons, null, 2)}\n`, 'utf8');
    await rename(sermonsFile, sermonBackup); sermonBackedUp = true;
    await rename(sermonTemp, sermonsFile); sermonInstalled = true;
    await safeUnlink(sermonBackup);
  } catch (error) {
    if (sermonInstalled) await safeUnlink(sermonsFile);
    if (sermonBackedUp) await rename(sermonBackup, sermonsFile);
    await safeUnlink(sermonTemp);
    throw error;
  }
};

export const writeBulletinFile = async ({ bulletins, bulletinsFile = bulletinsPath }) => {
  const token = randomUUID();
  const bulletinTemp = `${bulletinsFile}.${token}.tmp`;
  const bulletinBackup = `${bulletinsFile}.${token}.bak`;
  let bulletinBackedUp = false;
  let bulletinInstalled = false;
  await mkdir(path.dirname(bulletinsFile), { recursive: true });
  try {
    await writeFile(bulletinTemp, `${JSON.stringify(bulletins, null, 2)}\n`, 'utf8');
    await rename(bulletinsFile, bulletinBackup); bulletinBackedUp = true;
    await rename(bulletinTemp, bulletinsFile); bulletinInstalled = true;
    await safeUnlink(bulletinBackup);
  } catch (error) {
    if (bulletinInstalled) await safeUnlink(bulletinsFile);
    if (bulletinBackedUp) await rename(bulletinBackup, bulletinsFile);
    await safeUnlink(bulletinTemp);
    throw error;
  }
};

export const registerApprovedDraft = async ({ draft, sermons, bulletins, writeFiles = writeContentFiles }) => {
  const prepared = prepareApprovedRegistration({ draft, sermons, bulletins });
  if (prepared.errors.length) throw new Error(`Approved draft registration failed:\n- ${prepared.errors.join('\n- ')}`);
  await writeFiles(prepared.data);
  return prepared.data;
};

export const registerApprovedSermon = async ({ draft, sermons, bulletins, writeFile = writeSermonFile }) => {
  const prepared = prepareApprovedSermonRegistration({ draft, sermons, bulletins });
  if (prepared.errors.length) throw new Error(`Approved sermon registration failed:\n- ${prepared.errors.join('\n- ')}`);
  await writeFile({ sermons: prepared.data.sermons });
  return prepared.data;
};

export const registerApprovedBulletin = async ({ draft, sermons, bulletins, writeFile = writeBulletinFile }) => {
  const prepared = prepareApprovedBulletinRegistration({ draft, sermons, bulletins });
  if (prepared.errors.length) throw new Error(`Approved bulletin registration failed:\n- ${prepared.errors.join('\n- ')}`);
  await writeFile({ bulletins: prepared.data.bulletins });
  return prepared.data;
};

const parseArgs = (argv) => {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--input') args.input = argv[++index];
    else if (argv[index] === '--scope') args.scope = argv[++index];
    else if (argv[index] === '--help') args.help = true;
    else throw new Error(`Unsupported option: ${argv[index]}`);
  }
  return args;
};

const run = async () => {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.input) {
    console.log('Usage: npm run register -- --input drafts/approved-content-draft.json [--scope both|sermon|bulletin]');
    console.log('Approval is read from the draft and cannot be supplied as a command-line option.');
    if (!args.help) process.exitCode = 2;
    return;
  }
  const inputPath = path.resolve(root, args.input);
  const relativeInput = path.relative(draftRoot, inputPath);
  if (relativeInput.startsWith('..') || path.isAbsolute(relativeInput)) throw new Error('Approved draft input must remain under drafts/.');
  const draft = JSON.parse(await readFile(inputPath, 'utf8'));
  const sermons = JSON.parse(await readFile(sermonsPath, 'utf8'));
  const bulletins = JSON.parse(await readFile(bulletinsPath, 'utf8'));
  const scope = args.scope || 'both';
  if (!['both', 'sermon', 'bulletin'].includes(scope)) throw new Error(`Unsupported registration scope: ${scope}`);
  if (scope === 'sermon') {
    await registerApprovedSermon({ draft, sermons, bulletins });
    console.log('Approved sermon registered in content/sermons.json. Bulletin content was not changed.');
  } else if (scope === 'bulletin') {
    await registerApprovedBulletin({ draft, sermons, bulletins });
    console.log('Approved bulletin registered in content/bulletins.json. Sermon content was not changed.');
  } else {
    await registerApprovedDraft({ draft, sermons, bulletins });
    console.log('Approved draft registered in content/sermons.json and content/bulletins.json.');
  }
  console.log('No Git commit, push, or deployment was performed.');
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await run();
