import type { Filter } from "mongodb";
import { AppError } from "../../utils/app-error.ts";
import { escapeRegex, hasControlCharacters } from "../../utils/helpers.ts";
import {
  departmentModel,
  type DepartmentDocument,
  type DepartmentInsertFields,
  type DepartmentUpdateFields,
} from "./department.model.ts";

export type DepartmentDto = {
  id: string;
  _id: string;
  name: string;
  slug: string;
  description: string;
  image: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
};

export type PaginationMeta = {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
};

const NAME_MAX_LENGTH = 100;
const SLUG_MAX_LENGTH = 100;
const DESCRIPTION_MAX_LENGTH = 1000;
const IMAGE_URL_MAX_LENGTH = 2048;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function badRequest(message: string, details?: unknown): AppError {
  return new AppError(400, message, details);
}

export function slugifyDepartmentName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX_LENGTH)
    .replace(/-+$/g, "");
}

function validateName(value: unknown): string {
  if (typeof value !== "string") {
    throw badRequest("name must be a string", { field: "name" });
  }
  const trimmed = value.trim();
  if (trimmed.length < 2 || trimmed.length > NAME_MAX_LENGTH) {
    throw badRequest(`name must be between 2 and ${NAME_MAX_LENGTH} characters`, { field: "name" });
  }
  if (hasControlCharacters(trimmed)) {
    throw badRequest("name contains invalid characters", { field: "name" });
  }
  return trimmed;
}

function validateSlug(value: unknown): string {
  if (typeof value !== "string") {
    throw badRequest("slug must be a string", { field: "slug" });
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized.length > SLUG_MAX_LENGTH || !SLUG_PATTERN.test(normalized)) {
    throw badRequest("slug must contain only lowercase letters, numbers, and single hyphens", {
      field: "slug",
    });
  }
  return normalized;
}

function validateDescription(value: unknown): string {
  if (typeof value !== "string") {
    throw badRequest("description must be a string", { field: "description" });
  }
  const trimmed = value.trim();
  if (trimmed.length > DESCRIPTION_MAX_LENGTH) {
    throw badRequest(`description must be at most ${DESCRIPTION_MAX_LENGTH} characters`, {
      field: "description",
    });
  }
  if (hasControlCharacters(trimmed, true)) {
    throw badRequest("description contains invalid characters", { field: "description" });
  }
  return trimmed;
}

function validateImage(value: unknown): string {
  if (typeof value !== "string") {
    throw badRequest("image must be a string URL", { field: "image" });
  }
  const trimmed = value.trim();
  if (!trimmed) return "";

  if (trimmed.length > IMAGE_URL_MAX_LENGTH || hasControlCharacters(trimmed)) {
    throw badRequest("image must be a valid http(s) URL", { field: "image" });
  }

  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password
    ) {
      throw badRequest("image must be a valid http(s) URL", { field: "image" });
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw badRequest("image must be a valid http(s) URL", { field: "image" });
  }

  return trimmed;
}

function assertBodyObject(body: unknown): Record<string, unknown> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw badRequest("Request body must be a JSON object");
  }
  return body as Record<string, unknown>;
}

export function parsePositiveIntParam(
  value: unknown,
  field: string,
  fallback: number,
  max: number,
): number {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) {
    throw badRequest(`${field} must be a positive integer`, { field });
  }
  const parsed = Number(value.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
    throw badRequest(`${field} must be an integer between 1 and ${max}`, { field });
  }
  return parsed;
}

export function buildPaginationMeta(
  page: number,
  limit: number,
  total: number,
): PaginationMeta {
  const totalPages = total === 0 ? 0 : Math.ceil(total / limit);
  return {
    page,
    limit,
    total,
    totalPages,
    hasNextPage: page * limit < total,
    hasPrevPage: page > 1,
  };
}

function toDepartmentDto(doc: DepartmentDocument): DepartmentDto {
  const id = doc._id.toString();
  return {
    id,
    _id: id,
    name: doc.name,
    slug: doc.slug,
    description: typeof doc.description === "string" ? doc.description : "",
    image: typeof doc.image === "string" ? doc.image : "",
    isActive: doc.isActive !== false,
    createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : new Date().toISOString(),
    updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : new Date().toISOString(),
  };
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

export const departmentService = {
  async listPublic(query: Record<string, unknown>) {
    const search = typeof query.search === "string" ? query.search.trim() : typeof query.q === "string" ? query.q.trim() : "";
    if (search.length > 100) {
      throw badRequest("search query is too long");
    }

    const filter: Filter<DepartmentDocument> = { isActive: true };
    if (search) {
      filter.$or = [
        { name: { $regex: escapeRegex(search), $options: "i" } },
        { description: { $regex: escapeRegex(search), $options: "i" } },
      ];
    }

    const paginate = query.page !== undefined || query.limit !== undefined;
    const page = parsePositiveIntParam(query.page, "page", 1, 1_000_000);
    const limit = parsePositiveIntParam(query.limit, "limit", 100, 500);

    if (paginate) {
      const [items, total] = await Promise.all([
        departmentModel.findMany(filter, { sort: { name: 1 }, skip: (page - 1) * limit, limit }),
        departmentModel.count(filter),
      ]);
      return {
        departments: items.map(toDepartmentDto),
        pagination: buildPaginationMeta(page, limit, total),
      };
    }

    const items = await departmentModel.findMany(filter, { sort: { name: 1 }, limit: 500 });
    return {
      departments: items.map(toDepartmentDto),
      pagination: buildPaginationMeta(1, Math.max(items.length, 1), items.length),
    };
  },

  async listAdmin(query: Record<string, unknown>) {
    const filter: Filter<DepartmentDocument> = {};
    if (query.isActive !== undefined) {
      if (query.isActive !== "true" && query.isActive !== "false") {
        throw badRequest("isActive must be true or false");
      }
      filter.isActive = query.isActive === "true";
    }

    const page = parsePositiveIntParam(query.page, "page", 1, 1_000_000);
    const limit = parsePositiveIntParam(query.limit, "limit", 100, 500);
    const [items, total] = await Promise.all([
      departmentModel.findMany(filter, {
        sort: { name: 1 },
        skip: (page - 1) * limit,
        limit,
      }),
      departmentModel.count(filter),
    ]);

    return {
      departments: items.map(toDepartmentDto),
      pagination: buildPaginationMeta(page, limit, total),
    };
  },

  async getPublicByIdOrSlug(idOrSlug: string): Promise<DepartmentDto> {
    if (typeof idOrSlug !== "string" || !idOrSlug.trim()) {
      throw new AppError(404, "Department not found");
    }
    const doc = await departmentModel.findByIdOrSlug(idOrSlug);
    if (!doc || doc.isActive === false) {
      throw new AppError(404, "Department not found");
    }
    return toDepartmentDto(doc);
  },

  async getAdminByIdOrSlug(idOrSlug: string): Promise<DepartmentDto> {
    const doc = await departmentModel.findByIdOrSlug(idOrSlug);
    if (!doc) {
      throw new AppError(404, "Department not found");
    }
    return toDepartmentDto(doc);
  },

  async create(body: unknown): Promise<DepartmentDto> {
    const record = assertBodyObject(body);
    const name = validateName(record.name);

    let slug: string;
    if (record.slug !== undefined) {
      slug = validateSlug(record.slug);
    } else {
      slug = slugifyDepartmentName(name);
      if (!slug) {
        throw badRequest("Could not derive a valid slug from name; please provide slug explicitly");
      }
    }

    const description = record.description !== undefined ? validateDescription(record.description) : "";
    const imageValue = record.image !== undefined ? record.image : record.imageUrl;
    const image = imageValue !== undefined ? validateImage(imageValue) : "";

    if (record.isActive !== undefined && typeof record.isActive !== "boolean") {
      throw badRequest("isActive must be a boolean", { field: "isActive" });
    }
    const isActive = record.isActive === undefined ? true : record.isActive;

    const [slugConflict, nameConflict] = await Promise.all([
      departmentModel.findBySlug(slug),
      departmentModel.findByName(name),
    ]);
    if (slugConflict) {
      throw new AppError(409, "A department with this slug already exists");
    }
    if (nameConflict) {
      throw new AppError(409, "A department with this name already exists");
    }

    const fields: DepartmentInsertFields = { name, slug, description, image, isActive };
    try {
      const created = await departmentModel.insert(fields);
      return toDepartmentDto(created);
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AppError(409, "A department with this slug already exists");
      }
      throw error;
    }
  },

  async update(idOrSlug: string, body: unknown): Promise<DepartmentDto> {
    const existing = await departmentModel.findByIdOrSlug(idOrSlug);
    if (!existing) {
      throw new AppError(404, "Department not found");
    }

    const record = assertBodyObject(body);
    const updates: DepartmentUpdateFields = {};

    if (record.name !== undefined) updates.name = validateName(record.name);
    if (record.slug !== undefined) updates.slug = validateSlug(record.slug);
    if (record.description !== undefined) updates.description = validateDescription(record.description);

    const imageValue = record.image !== undefined ? record.image : record.imageUrl;
    if (imageValue !== undefined) updates.image = validateImage(imageValue);

    if (record.isActive !== undefined) {
      if (typeof record.isActive !== "boolean") {
        throw badRequest("isActive must be a boolean", { field: "isActive" });
      }
      updates.isActive = record.isActive;
    }

    if (Object.keys(updates).length === 0) {
      throw badRequest("Provide at least one editable field: name, slug, description, image, or isActive");
    }

    if (updates.slug && updates.slug !== existing.slug) {
      const slugConflict = await departmentModel.findBySlug(updates.slug);
      if (slugConflict && slugConflict._id.toString() !== existing._id.toString()) {
        throw new AppError(409, "A department with this slug already exists");
      }
    }

    if (updates.name && updates.name.toLowerCase() !== existing.name.toLowerCase()) {
      const nameConflict = await departmentModel.findByName(updates.name);
      if (nameConflict && nameConflict._id.toString() !== existing._id.toString()) {
        throw new AppError(409, "A department with this name already exists");
      }
    }

    try {
      const updated = await departmentModel.updateById(existing._id.toString(), updates);
      if (!updated) {
        throw new AppError(404, "Department not found");
      }
      return toDepartmentDto(updated);
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AppError(409, "A department with this slug already exists");
      }
      throw error;
    }
  },

  async deactivate(idOrSlug: string): Promise<DepartmentDto> {
    const existing = await departmentModel.findByIdOrSlug(idOrSlug);
    if (!existing) {
      throw new AppError(404, "Department not found");
    }
    const updated = await departmentModel.updateById(existing._id.toString(), { isActive: false });
    if (!updated) {
      throw new AppError(404, "Department not found");
    }
    return toDepartmentDto(updated);
  },

  async activate(idOrSlug: string): Promise<DepartmentDto> {
    const existing = await departmentModel.findByIdOrSlug(idOrSlug);
    if (!existing) {
      throw new AppError(404, "Department not found");
    }
    const updated = await departmentModel.updateById(existing._id.toString(), { isActive: true });
    if (!updated) {
      throw new AppError(404, "Department not found");
    }
    return toDepartmentDto(updated);
  },
};
