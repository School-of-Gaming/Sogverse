/**
 * Sets up the SV Seat custom object in a Klaviyo account, idempotently: the
 * data source the profile sync writes the records through, the object type
 * with its properties, its relationship to Profile, the mapping from the
 * ingested document to both, and activation. Prints the data source id to set
 * as KLAVIYO_SEAT_DATA_SOURCE_ID and the object type id to set as
 * KLAVIYO_SEAT_OBJECT_TYPE_ID (src/lib/klaviyo-sync/CLAUDE.md).
 *
 *   npx tsx scripts/klaviyo-seat-object.ts                          # staging's account
 *   npx tsx scripts/klaviyo-seat-object.ts --production             # production's
 *   npx tsx scripts/klaviyo-seat-object.ts --production --dry-run   # reads, prints the writes
 *
 * Reads KLAVIYO_PRIVATE_API_KEY, or KLAVIYO_PRIVATE_API_KEY_PRODUCTION with
 * --production, from the shell or `.env.local` (the shell wins); the key needs
 * the Custom Objects read and write scopes. The object's name, properties and
 * the document's field names come from the contract (`SEAT_OBJECT`), the same
 * constant the sync builds the records from, so the mapping and the records
 * cannot disagree; each property goes under the permanent id the contract gives
 * it, which is how Klaviyo and the mapping know it. A draft schema is set to
 * the contract's properties, each difference printed by name and id. A run
 * against an account that already has the object active changes nothing: it
 * checks the active object's properties, matched by id, and its mapping's data
 * source against the contract, and prints the ids only when they match,
 * failing with the differences otherwise. With --dry-run it reads the
 * account and prints every write it would make instead of making it.
 * Writes nothing to disk.
 *
 * A write to a Klaviyo account: run it with the owner's say.
 */

import fs from "node:fs";
import path from "node:path";
import { SEAT_OBJECT } from "@/lib/klaviyo-sync/contract";

const envPath = path.join(process.cwd(), ".env.local");
if (fs.existsSync(envPath)) process.loadEnvFile(envPath);

const production = process.argv.includes("--production");
const dryRun = process.argv.includes("--dry-run");
const keyVar = `KLAVIYO_PRIVATE_API_KEY${production ? "_PRODUCTION" : ""}`;
const privateKey = process.env[keyVar]?.trim() ?? "";
if (privateKey === "") {
  console.error(`Missing ${keyVar} — set it in the shell or in .env.local`);
  process.exit(1);
}

const API = "https://a.klaviyo.com/api";
/** The revision the app's client pins (`src/lib/klaviyo.ts`); move the two together. */
const REVISION = "2026-10-15";
const JSON_API = "application/vnd.api+json";

/** The data source's title: unique within the account's custom-objects namespace. */
const DATA_SOURCE_TITLE = "Sogverse SV Seat";
/** A placeholder for an id a dry run would have been answered with. */
const NOT_CREATED = "<created by this run>";

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(value: unknown, ...keys: string[]): unknown {
  let current = value;
  for (const key of keys) current = isRecord(current) ? current[key] : undefined;
  return current;
}

function text(value: unknown, what: string): string {
  if (typeof value !== "string" || value === "") throw new Error(`Klaviyo answered no ${what}`);
  return value;
}

/** One call; a write in a dry run is printed instead and answers null. */
async function api(method: "GET" | "POST" | "PATCH", route: string, body?: Json): Promise<unknown> {
  if (dryRun && method !== "GET") {
    console.log(`\n[dry run] ${method} ${route}\n${JSON.stringify(body, null, 2)}`);
    return null;
  }
  const response = await fetch(route.startsWith("https://") ? route : `${API}${route}`, {
    method,
    headers: {
      Authorization: `Klaviyo-API-Key ${privateKey}`,
      revision: REVISION,
      Accept: JSON_API,
      ...(body === undefined ? {} : { "Content-Type": JSON_API }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answer: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      `${method} ${route} answered ${response.status}: ${JSON.stringify(field(answer, "errors"))}`,
    );
  }
  return answer;
}

/** Every resource of a paged list, following `links.next`. */
async function list(route: string): Promise<Json[]> {
  const resources: Json[] = [];
  let next: unknown = route;
  while (typeof next === "string") {
    const page = await api("GET", next);
    const data = field(page, "data");
    if (Array.isArray(data)) resources.push(...data.filter(isRecord));
    next = field(page, "links", "next");
  }
  return resources;
}

/** The contract's properties under their permanent ids, in id order. */
const properties = Object.entries(SEAT_OBJECT.properties)
  .map(([name, { id, type }]) => ({ id, name, type }))
  .sort((a, b) => a.id - b.id);

/**
 * How a schema's properties differ from the contract's, matched by id, each
 * difference naming the property by name and id; none when they agree.
 */
function propertyDifferences(schema: unknown): string[] {
  const listed = field(schema, "data", "attributes", "properties");
  const held = new Map<unknown, { name: unknown; type: unknown }>(
    (Array.isArray(listed) ? listed : []).map((h) => [
      field(h, "id"),
      { name: field(h, "name"), type: field(h, "type") },
    ]),
  );
  const problems: string[] = [];
  for (const p of properties) {
    const h = held.get(p.id);
    if (h === undefined) {
      problems.push(`property ${p.name} (id ${p.id}, ${p.type}) is missing`);
      continue;
    }
    if (h.name !== p.name) {
      problems.push(`property id ${p.id} is named ${String(h.name)}, the contract says ${p.name}`);
    }
    if (h.type !== p.type) {
      problems.push(`property ${p.name} (id ${p.id}) is ${String(h.type)}, the contract says ${p.type}`);
    }
  }
  const contractIds = new Set<unknown>(properties.map((p) => p.id));
  const retiredIds = new Set<unknown>(SEAT_OBJECT.retiredPropertyIds);
  for (const [id, h] of held) {
    if (contractIds.has(id)) continue;
    const retired = retiredIds.has(id) ? ", its id retired" : "";
    problems.push(`property ${String(h.name)} (id ${String(id)}) is not in the contract${retired}`);
  }
  return problems;
}

async function dataSourceId(): Promise<string> {
  const sources = await list(
    `/data-sources?filter=${encodeURIComponent("equals(namespace,'custom-objects')")}&page[size]=100`,
  );
  const found = sources.find((s) => field(s, "attributes", "title") === DATA_SOURCE_TITLE);
  if (found !== undefined) {
    console.log(`Data source "${DATA_SOURCE_TITLE}" exists.`);
    return text(found.id, "data source id");
  }
  const created = await api("POST", "/data-sources", {
    data: {
      type: "data-source",
      attributes: {
        title: DATA_SOURCE_TITLE,
        visibility: "private",
        namespace: "custom-objects",
        description: "Sogverse's profile sync: one record per seat a parent or their gamer has held.",
      },
    },
  });
  if (created === null) return NOT_CREATED;
  console.log(`Data source "${DATA_SOURCE_TITLE}" created.`);
  return text(field(created, "data", "id"), "data source id");
}

/**
 * The object type's id, and its schemas: the draft's id to settle and
 * activate, or, when the object is active with no draft, the current schema's
 * id to check.
 */
async function objectSchemas(): Promise<
  { typeId: string } & ({ draft: string } | { current: string })
> {
  const types = await list("/object-types?include=draft-schema,current-schema");
  const found = types.find((t) => field(t, "attributes", "title") === SEAT_OBJECT.title);
  if (found === undefined) {
    const created = await api("POST", "/object-types", {
      data: {
        type: "object-type",
        attributes: {
          title: SEAT_OBJECT.title,
          description: "A seat a parent or their gamer has held, ended ones kept.",
          "object-schema": {
            data: { type: "object-schema", attributes: { properties } },
          },
        },
      },
    });
    if (created === null) return { typeId: NOT_CREATED, draft: NOT_CREATED };
    console.log(`Object type "${SEAT_OBJECT.title}" created.`);
    return {
      typeId: text(field(created, "data", "id"), "object type id"),
      draft: text(field(created, "data", "relationships", "draft-schema", "data", "id"), "draft schema id"),
    };
  }

  const typeId = text(found.id, "object type id");
  const draft = field(found, "relationships", "draft-schema", "data", "id");
  if (typeof draft === "string" && draft !== "") {
    console.log(`Object type "${SEAT_OBJECT.title}" exists, with a draft schema.`);
    return { typeId, draft };
  }
  console.log(`Object type "${SEAT_OBJECT.title}" exists, active, with no draft.`);
  return {
    typeId,
    current: text(field(found, "relationships", "current-schema", "data", "id"), "current schema id"),
  };
}

/**
 * Refuse an active object that is not the contract's: one whose properties
 * differ from it by id, name or type, or whose mapping reads another data
 * source. Either
 * would leave the sync writing records Klaviyo cannot read, refused only in
 * the ingestion log, so the run fails, naming the differences, rather than
 * printing an id as if the account were set up.
 *
 * The mapping's data source is read off `source.source_id` of each property
 * and relationship mapping. Klaviyo's reference shows it on a relationship
 * mapping's example and does not name it in the schema, so a mapping that
 * answers none is reported as unverified rather than taken as a match.
 */
async function checkActive(schemaId: string, sourceId: string): Promise<void> {
  const problems = propertyDifferences(await api("GET", `/object-schemas/${schemaId}`));

  // Klaviyo gives a schema's source mapping the schema's own id.
  const mapping = await api("GET", `/source-mappings/${schemaId}`);
  const mappings = ["property_mappings", "relationship_mappings"].flatMap((key) => {
    const entries = field(mapping, "data", "attributes", key);
    return Array.isArray(entries) ? entries : [];
  });
  const sources = new Set(
    mappings.map((m) => field(m, "source", "source_id")).filter((s) => typeof s === "string"),
  );
  for (const other of sources) {
    if (other !== sourceId) problems.push(`the mapping reads data source ${String(other)}, not ${sourceId}`);
  }

  if (problems.length > 0) {
    throw new Error(
      `Object type "${SEAT_OBJECT.title}" is active but is not the contract's:\n- ${problems.join("\n- ")}\n` +
        "Edit it in Klaviyo (Data → Custom objects) into a draft, then run this again.",
    );
  }
  if (sources.size === 0) {
    console.warn(
      `Warning: the active mapping names no data source, so it could not be checked against ${sourceId}.`,
    );
  }
  console.log(`Its properties and its mapping's data source match the contract.`);
}

/** Bring the draft's properties to the contract's, when they differ, naming what changes. */
async function settleProperties(schemaId: string, schema: unknown): Promise<void> {
  const differences = propertyDifferences(schema);
  if (differences.length === 0) return;
  console.log(`Setting the draft's properties to the contract's:\n- ${differences.join("\n- ")}`);
  await api("PATCH", `/object-schemas/${schemaId}`, {
    data: { type: "object-schema", id: schemaId, attributes: { properties } },
  });
}

/** The ULID of the schema's relationship to Profile, made when it has none. */
async function profileRelationshipId(schemaId: string): Promise<string> {
  const read = async () => {
    const schema = await api(
      "GET",
      `/object-schemas/${schemaId}?include=profile-object-schemas`,
    );
    const included = field(schema, "included");
    const relationship = Array.isArray(included)
      ? included.find(
          (item) =>
            field(item, "type") === "profile-object-schema" &&
            field(item, "meta", "name") === SEAT_OBJECT.profileRelationship,
        )
      : undefined;
    const id = field(relationship, "meta", "relationship_id");
    return typeof id === "string" && id !== "" ? id : null;
  };

  const existing = await read();
  if (existing !== null) return existing;
  const created = await api(
    "POST",
    `/object-schemas/${schemaId}/relationships/profile-object-schemas`,
    {
      data: [
        {
          type: "profile-object-schema",
          id: "profile",
          meta: {
            name: SEAT_OBJECT.profileRelationship,
            description: "The parent account whose family holds the seat.",
          },
        },
      ],
    },
  );
  if (created === null && dryRun) return NOT_CREATED;
  return text(await read(), "profile relationship id");
}

async function main() {
  console.log(`Klaviyo account of ${keyVar}${dryRun ? " (dry run)" : ""}.`);
  const sourceId = await dataSourceId();
  const schemas = await objectSchemas();

  if ("current" in schemas) {
    await checkActive(schemas.current, sourceId);
  } else {
    const schemaId = schemas.draft;
    const schema =
      schemaId === NOT_CREATED ? null : await api("GET", `/object-schemas/${schemaId}`);
    if (schema !== null) await settleProperties(schemaId, schema);
    const relationshipId =
      schemaId === NOT_CREATED ? NOT_CREATED : await profileRelationshipId(schemaId);

    // Klaviyo gives a draft schema's source mapping the schema's own id.
    await api("PATCH", `/source-mappings/${schemaId}`, {
      data: {
        type: "source-mapping",
        id: schemaId,
        attributes: {
          property_mappings: properties.map((p) => ({
            id: p.id,
            type: "simple",
            source: {
              source_id: sourceId,
              id_path: `$['${SEAT_OBJECT.recordIdField}']`,
              data_path: `$['${p.name}']`,
            },
          })),
          relationship_mappings: [
            {
              relationship_id: relationshipId,
              type: "simple",
              source: {
                source_id: sourceId,
                id_path: `$['${SEAT_OBJECT.recordIdField}']`,
                type: "profile",
                related_id_paths: [
                  { identifier_type: "klaviyo-id", path: `$['${SEAT_OBJECT.profileIdField}']` },
                ],
              },
            },
          ],
        },
      },
    });
    await api("PATCH", `/object-schemas/${schemaId}`, {
      data: { type: "object-schema", id: schemaId, attributes: { status: "active" } },
    });
    if (!dryRun) {
      console.log(
        `Activation requested; Klaviyo shows the object as publishing, then active, under Data → Custom objects.`,
      );
    }
  }

  const suffix = production ? "_PRODUCTION" : "";
  console.log(`\nKLAVIYO_SEAT_DATA_SOURCE_ID${suffix}=${sourceId}`);
  console.log(`KLAVIYO_SEAT_OBJECT_TYPE_ID${suffix}=${schemas.typeId}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
