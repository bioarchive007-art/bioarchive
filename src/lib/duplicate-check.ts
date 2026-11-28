import { SheetRow } from '@/types';
import { PROFESSORS, resolveCanonicalProfessor } from '@/data/professors';
import { getFileProfessors, normalizeCourseCode, stripHiddenRemarks } from '@/lib/utils';

export interface DuplicateCheckCandidate {
  courseCode?: string;
  courseName?: string;
  semester?: string;
  year?: string;
  professor?: string;
  professor2?: string;
  professor3?: string;
  fileType?: string;
  examType?: string;
  contentScope?: string;
  fileName?: string;
  originalFileName?: string;
  remarks?: string;
  authorName?: string;
  authorBatch?: string;
  md5Hash?: string;
}

const ALL_CANONICAL_PROFESSORS = PROFESSORS.map((p) => p.name);

const ROMAN_NUMERALS: Record<string, string> = {
  i: '1',
  ii: '2',
  iii: '3',
  iv: '4',
  v: '5',
};

/**
 * Returns true if a file record has already been archived/demoted.
 */
export function isArchivedStatus(status?: string): boolean {
  const normalized = (status || '').trim().toLowerCase();
  return normalized === 'archived_duplicate' || normalized.startsWith('archived');
}

/**
 * Strips system tracking and structured bracket tags from remarks so only
 * user-authored text remains for keyword inspection.
 */
function getCleanUserRemarks(remarks?: string): string {
  if (!remarks) return '';
  return stripHiddenRemarks(remarks)
    .replace(/\[Content:\s*[^\]]+\]/gi, ' ')
    .replace(/\[Author:\s*[^\]]+\]/gi, ' ')
    .replace(/\[Batch:\s*[^\]]+\]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts explicit `[Content: ...]` value from remarks if present.
 */
function extractContentTagFromRemarks(remarks?: string): string {
  if (!remarks) return '';
  const match = remarks.match(/\[Content:\s*([^\]]+)\]/i);
  return match ? match[1].trim() : '';
}

/**
 * Normalizes a text string for scope detection (pre-midsemester, post-midsemester, full-semester).
 */
function detectScopeKeywords(text: string): string {
  if (!text) return '';
  const normalized = text.toLowerCase();

  const hasPreMid = /(?:^|[^a-z0-9])pre[\s._-]*(?:mid|ms)(?:[\s._-]*sem(?:ester)?)?(?=$|[^a-z0-9])/i.test(normalized);
  const hasPostMid = /(?:^|[^a-z0-9])post[\s._-]*(?:mid|ms)(?:[\s._-]*sem(?:ester)?)?(?=$|[^a-z0-9])/i.test(normalized);
  const hasFullSem = /(?:^|[^a-z0-9])full[\s._-]*sem(?:ester)?(?=$|[^a-z0-9])/i.test(normalized);

  if (hasPreMid && hasPostMid) return 'full-semester';
  if (hasPreMid) return 'pre-midsemester';
  if (hasPostMid) return 'post-midsemester';
  if (hasFullSem) return 'full-semester';
  return '';
}

/**
 * Extracts a normalized content scope/portion signature from `contentScope`,
 * `remarks`, `fileName`, and `originalFileName`.
 *
 * Ensures Pre-Midsemester, Post-Midsemester, Full Semester, Chapterwise (...),
 * and Other (...) remain distinct.
 */
export function extractScopeSignature(item: DuplicateCheckCandidate): string {
  const rawScope = (item.contentScope || extractContentTagFromRemarks(item.remarks) || '').trim();

  if (rawScope) {
    const cleanScope = rawScope.toLowerCase().replace(/\s+/g, ' ').trim();
    const keywordScope = detectScopeKeywords(cleanScope);

    // If the scope value itself is purely one of the canonical semester scopes, normalize it
    if (
      keywordScope &&
      !cleanScope.startsWith('chapterwise') &&
      !cleanScope.startsWith('other')
    ) {
      return keywordScope;
    }

    // Normalize custom scopes like "Other (Pre Mid Sem)" or "Chapterwise (Chapter 3)"
    const parenMatch = cleanScope.match(/^(other|chapterwise)\s*\((.+)\)$/i);
    if (parenMatch) {
      const inner = parenMatch[2].trim();
      const innerKeyword = detectScopeKeywords(inner);
      if (parenMatch[1].toLowerCase() === 'other' && innerKeyword) {
        return innerKeyword;
      }
      return `${parenMatch[1].toLowerCase()} (${inner})`;
    }

    return cleanScope;
  }

  // Fallback for legacy rows or fileTypes without explicit contentScope:
  // inspect filenames and user remarks for explicit pre-mid / post-mid / full-sem mentions.
  const combinedText = [
    item.originalFileName || '',
    item.fileName || '',
    getCleanUserRemarks(item.remarks),
  ]
    .filter(Boolean)
    .join(' ');

  return detectScopeKeywords(combinedText);
}

/**
 * Extracts quiz number (e.g. "1", "2") from text if present.
 */
function extractQuizNumber(text: string): string {
  if (!text) return '';
  const match =
    text.match(/(?:^|[^a-z0-9])quiz[\s._-]*(?:no\.?[\s._-]*)?(\d+|i{1,3}|iv|v)(?=$|[^a-z0-9])/i) ||
    text.match(/(?:^|[^a-z0-9])q[\s._-]*(\d+)(?=$|[^a-z0-9])/i);
  if (!match) return '';
  const raw = match[1].toLowerCase();
  return ROMAN_NUMERALS[raw] || raw;
}

/**
 * Extracts a normalized exam identity from `examType`, filenames, and user remarks.
 * Distinguishes Mid-Semester, End-Semester, Quiz 1, Quiz 2, Supplementary, etc.
 */
export function extractExamIdentity(item: DuplicateCheckCandidate): string {
  const rawExam = (item.examType || '').trim().toLowerCase();
  const cleanExam = rawExam.replace(/[\s._-]+/g, '_');
  const combinedText = [
    item.examType || '',
    item.originalFileName || '',
    item.fileName || '',
    getCleanUserRemarks(item.remarks),
  ]
    .filter(Boolean)
    .join(' ');

  if (
    cleanExam === 'mid_semester' ||
    cleanExam === 'midsemester' ||
    cleanExam === 'mid_sem' ||
    cleanExam === 'mid' ||
    cleanExam === 'ms'
  ) {
    return 'ms';
  }

  if (
    cleanExam === 'end_semester' ||
    cleanExam === 'endsemester' ||
    cleanExam === 'end_sem' ||
    cleanExam === 'end' ||
    cleanExam === 'es'
  ) {
    return 'es';
  }

  if (
    cleanExam.includes('quiz') ||
    /(?:^|[^a-z0-9])quiz(?=$|[^a-z0-9])/i.test(combinedText) ||
    /(?:^|[^a-z0-9])q[\s._-]*\d+(?=$|[^a-z0-9])/i.test(combinedText)
  ) {
    const quizNum = extractQuizNumber(item.examType || '') || extractQuizNumber(combinedText);
    return quizNum ? `quiz:${quizNum}` : 'quiz';
  }

  if (cleanExam === 'supplementary' || cleanExam === 'supp' || cleanExam === 'supple') {
    return 'supplementary';
  }

  if (rawExam) {
    return rawExam.replace(/\s+/g, ' ');
  }

  return '';
}

/**
 * Normalizes course identity from `courseCode` (canonicalized oldCode like `b202`)
 * and `courseName`.
 */
function normalizeCourseIdentity(item: DuplicateCheckCandidate): { code: string; name: string } {
  const code = item.courseCode ? normalizeCourseCode(item.courseCode).oldCode.toLowerCase() : '';
  const name = (item.courseName || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return { code, name };
}

function isSameCourse(a: DuplicateCheckCandidate, b: DuplicateCheckCandidate): boolean {
  const courseA = normalizeCourseIdentity(a);
  const courseB = normalizeCourseIdentity(b);

  if (courseA.code && courseB.code) {
    return courseA.code === courseB.code;
  }
  return courseA.name !== '' && courseA.name === courseB.name;
}

/**
 * Normalizes a semester string (e.g. "Sem 3" -> "3", "ADVANCE COURSES" -> "advance courses").
 */
function normalizeSemester(semester?: string): string {
  return String(semester || '')
    .trim()
    .toLowerCase()
    .replace(/^sem(?:ester)?\s+/i, '')
    .replace(/\s+/g, ' ');
}

/**
 * Normalizes all assigned professors (professor, professor2, professor3) into
 * a sorted list of canonical lowercase names.
 */
export function normalizeProfessorSet(item: DuplicateCheckCandidate): string[] {
  const profs = getFileProfessors({
    professor: item.professor,
    professor2: item.professor2,
    professor3: item.professor3,
  });

  const normalized = profs
    .map((p) => {
      const canonical = resolveCanonicalProfessor(p, ALL_CANONICAL_PROFESSORS);
      return canonical
        .replace(/^(Dr\.|Prof\.|Dr|Prof)[\s._-]*/i, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
    })
    .filter(Boolean);

  return Array.from(new Set(normalized)).sort();
}

function isSameProfessorSet(a: DuplicateCheckCandidate, b: DuplicateCheckCandidate): boolean {
  const setA = normalizeProfessorSet(a);
  const setB = normalizeProfessorSet(b);
  if (setA.length !== setB.length) return false;
  return setA.every((prof, idx) => prof === setB[idx]);
}

/**
 * Normalizes a file name (excluding extension) for duplicate comparison.
 */
export function normalizeFileNameForComparison(fileName?: string): string {
  if (!fileName) return '';
  const withoutExt = fileName.replace(/\.[^/.]+$/, '');
  return withoutExt
    .toLowerCase()
    .replace(/[_\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeAuthorField(val?: string): string {
  return (val || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Checks whether two records match on core academic slot metadata
 * (course, semester, year, fileType, exam identity, and content scope).
 */
function matchesCoreSlot(existing: DuplicateCheckCandidate, incoming: DuplicateCheckCandidate): boolean {
  if (!isSameCourse(existing, incoming)) return false;

  const semA = normalizeSemester(existing.semester);
  const semB = normalizeSemester(incoming.semester);
  if (!semA || !semB || semA !== semB) return false;

  const yearA = String(existing.year || '').trim();
  const yearB = String(incoming.year || '').trim();
  if (!yearA || !yearB || yearA !== yearB) return false;

  const typeA = (existing.fileType || '').trim().toLowerCase();
  const typeB = (incoming.fileType || '').trim().toLowerCase();
  if (!typeA || !typeB || typeA !== typeB) return false;

  const scopeA = extractScopeSignature(existing);
  const scopeB = extractScopeSignature(incoming);
  if (scopeA !== scopeB) return false;

  const examA = extractExamIdentity(existing);
  const examB = extractExamIdentity(incoming);
  if (examA !== examB) return false;

  return true;
}

/**
 * Checks whether an existing record and an incoming upload are exact metadata duplicates
 * across all necessary columns.
 */
export function isMetadataDuplicate(
  existing: DuplicateCheckCandidate,
  incoming: DuplicateCheckCandidate
): boolean {
  if (!matchesCoreSlot(existing, incoming)) return false;

  if (!isSameProfessorSet(existing, incoming)) return false;

  const fileType = (incoming.fileType || existing.fileType || '').trim().toLowerCase();

  // For notes, different authors/batches are distinct contributions
  if (fileType === 'notes') {
    const authorA = normalizeAuthorField(existing.authorName);
    const authorB = normalizeAuthorField(incoming.authorName);
    if (authorA !== authorB) return false;

    const batchA = normalizeAuthorField(existing.authorBatch);
    const batchB = normalizeAuthorField(incoming.authorBatch);
    if (batchA !== batchB) return false;
  }

  // For multi-file categories (slides, notes, lab, assignment, other) or qpaper with examType='other',
  // distinct topics/file names (e.g., Lecture 1 vs Lecture 2, Lab 1 vs Lab 2) are NOT duplicates.
  const examIdentity = extractExamIdentity(incoming) || extractExamIdentity(existing);
  const requiresFileNameMatch =
    fileType !== 'qpaper' || examIdentity === 'other' || examIdentity === '';

  if (requiresFileNameMatch) {
    const nameA = normalizeFileNameForComparison(existing.fileName || existing.originalFileName);
    const nameB = normalizeFileNameForComparison(incoming.fileName || incoming.originalFileName);
    if (!nameA || !nameB || nameA !== nameB) return false;
  }

  return true;
}

/**
 * Finds all active (non-archived) existing rows that are exact duplicates of the incoming upload.
 * Checks both MD5 hash (when non-conflicting on core slot) and full-column metadata equality.
 */
export function findDuplicateMatches(
  rows: SheetRow[],
  incoming: DuplicateCheckCandidate,
  md5Hash?: string
): SheetRow[] {
  const cleanHash = (md5Hash || incoming.md5Hash || '').trim().toLowerCase();
  const matches: SheetRow[] = [];
  const seenIds = new Set<string>();

  for (const row of rows) {
    if (isArchivedStatus(row.status)) continue;

    const rowHash = (row.md5Hash || '').trim().toLowerCase();
    const isHashMatch =
      cleanHash !== '' &&
      rowHash !== '' &&
      rowHash === cleanHash &&
      matchesCoreSlot(row, incoming);

    const isMetaMatch = isMetadataDuplicate(row, incoming);

    if (isHashMatch || isMetaMatch) {
      const key = row.fileId || `${row.driveFileId}:${row.fileName}`;
      if (!seenIds.has(key)) {
        seenIds.add(key);
        matches.push(row);
      }
    }
  }

  return matches;
}

/**
 * Returns the first active duplicate match, or null if none exist.
 */
export function findDuplicateMatch(
  rows: SheetRow[],
  incoming: DuplicateCheckCandidate,
  md5Hash?: string
): SheetRow | null {
  const matches = findDuplicateMatches(rows, incoming, md5Hash);
  return matches[0] || null;
}
