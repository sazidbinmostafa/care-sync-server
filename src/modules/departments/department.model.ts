import { ObjectId, type Collection, type Filter, type Sort } from "mongodb";
import { getDB } from "../../config/db.ts";
import { COLLECTIONS } from "../../utils/constants.ts";
import { escapeRegex } from "../../utils/helpers.ts";

export type DepartmentDocument = {
  _id: ObjectId;
  name: string;
  slug: string;
  description: string;
  image: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type DepartmentInsertFields = Omit<DepartmentDocument, "_id" | "createdAt" | "updatedAt">;

export type DepartmentUpdateFields = Partial<
  Pick<DepartmentDocument, "name" | "slug" | "description" | "image" | "isActive">
>;

function getCollection(): Collection<DepartmentDocument> {
  return getDB().collection<DepartmentDocument>(COLLECTIONS.departments);
}

export const departmentModel = {
  async insert(
    fields: DepartmentInsertFields,
    session?: import("mongodb").ClientSession,
  ): Promise<DepartmentDocument> {
    const now = new Date();
    const doc: DepartmentDocument = {
      _id: new ObjectId(),
      ...fields,
      createdAt: now,
      updatedAt: now,
    };
    await getCollection().insertOne(doc, { session });
    return doc;
  },

  async findById(id: string): Promise<DepartmentDocument | null> {
    if (!ObjectId.isValid(id)) return null;
    return getCollection().findOne({ _id: new ObjectId(id) });
  },

  async findBySlug(slug: string): Promise<DepartmentDocument | null> {
    return getCollection().findOne({ slug: slug.trim().toLowerCase() });
  },

  async findByIdOrSlug(idOrSlug: string): Promise<DepartmentDocument | null> {
    const trimmed = idOrSlug.trim();
    if (!trimmed) return null;

    if (ObjectId.isValid(trimmed)) {
      const byId = await getCollection().findOne({ _id: new ObjectId(trimmed) });
      if (byId) return byId;
    }
    return getCollection().findOne({ slug: trimmed.toLowerCase() });
  },

  async findByName(name: string): Promise<DepartmentDocument | null> {
    const trimmed = name.trim();
    if (!trimmed) return null;
    return getCollection().findOne({
      name: { $regex: `^${escapeRegex(trimmed)}$`, $options: "i" },
    });
  },

  async findMatchingByKey(value: string): Promise<DepartmentDocument[]> {
    const trimmed = value.trim();
    if (!trimmed) return [];

    const filters: Filter<DepartmentDocument>[] = [
      { slug: trimmed.toLowerCase() },
      { name: { $regex: `^${escapeRegex(trimmed)}$`, $options: "i" } },
    ];
    if (ObjectId.isValid(trimmed)) {
      filters.push({ _id: new ObjectId(trimmed) });
    }

    return getCollection().find({ $or: filters }).toArray();
  },

  async findMany(
    filter: Filter<DepartmentDocument>,
    options?: { sort?: Sort; skip?: number; limit?: number },
  ): Promise<DepartmentDocument[]> {
    const sort: Sort = options?.sort ?? { name: 1 };
    let cursor = getCollection().find(filter).sort(sort);

    if (typeof options?.skip === "number" && options.skip > 0) {
      cursor = cursor.skip(options.skip);
    }
    if (typeof options?.limit === "number" && options.limit > 0) {
      cursor = cursor.limit(options.limit);
    }

    return cursor.toArray();
  },

  async count(filter: Filter<DepartmentDocument>): Promise<number> {
    return getCollection().countDocuments(filter);
  },

  async updateById(
    id: string,
    fields: DepartmentUpdateFields,
  ): Promise<DepartmentDocument | null> {
    if (!ObjectId.isValid(id)) return null;

    const $set: Partial<DepartmentDocument> = { updatedAt: new Date() };
    if (fields.name !== undefined) $set.name = fields.name;
    if (fields.slug !== undefined) $set.slug = fields.slug;
    if (fields.description !== undefined) $set.description = fields.description;
    if (fields.image !== undefined) $set.image = fields.image;
    if (fields.isActive !== undefined) $set.isActive = fields.isActive;

    return getCollection().findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set },
      { returnDocument: "after" },
    );
  },
};
