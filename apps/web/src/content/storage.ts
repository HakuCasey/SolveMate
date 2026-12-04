import type { Course } from "@solvemate/contracts";
import { courses as bundledCourses } from "../data/catalog";
import { ContentError, type ReleaseManifest } from "./contracts";

export interface InstallOptions {
  materialId?: string;
  repairVersion?: string;
}

export interface SavedCourse {
  courseId: string;
  version: string;
  manifest: ReleaseManifest;
  archive: Uint8Array;
  installedAt: number;
  available?: boolean;
}
export interface InstalledCourse extends SavedCourse {
  course: Course;
}
export interface CourseHead {
  courseId: string;
  version: string;
}
export interface ContentSnapshot {
  installed: InstalledCourse[];
  heads: CourseHead[];
  activeCourses: Course[];
  allCourses: Course[];
  missingHeads: CourseHead[];
}

export function makeSnapshot(
  installed: InstalledCourse[] = [],
  heads: CourseHead[] = [],
  missingHeads: CourseHead[] = [],
): ContentSnapshot {
  const downloaded = heads.map((head) => {
    const record = installed.find(
      (item) =>
        item.courseId === head.courseId && item.version === head.version,
    );
    if (!record)
      throw new ContentError("本地课程版本记录不完整，原有记录已保留。");
    return record.course;
  });
  const activeCourses = bundledCourses.map(
    (course) => downloaded.find((item) => item.id === course.id) ?? course,
  );
  activeCourses.push(
    ...downloaded.filter(
      (course) => !activeCourses.some((item) => item.id === course.id),
    ),
  );
  const allCourses = [...activeCourses];
  for (const course of [
    ...bundledCourses,
    ...installed.map((item) => item.course),
  ]) {
    if (
      !allCourses.some(
        (item) => item.id === course.id && item.version === course.version,
      )
    )
      allCourses.push(course);
  }
  return { installed, heads, activeCourses, allCourses, missingHeads };
}

/** 缺失文件仍保留服务端版本指针，用于安全地重新下载同一版本。 */
export function storedVersion(snapshot: ContentSnapshot, courseId: string) {
  return (
    [...snapshot.heads, ...snapshot.missingHeads].find(
      (head) => head.courseId === courseId,
    )?.version ?? null
  );
}

export class ContentConflictError extends ContentError {
  constructor() {
    super("其他窗口已更新这门课程，请刷新后再试。");
  }
}
