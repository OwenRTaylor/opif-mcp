#!/usr/bin/env node
import Server from "@modelcontextprotocol-sdk/server/index.js";
import StdioServerTransport from "@modelcontextprotocol-sdk/server/stdio.js";
import { 
  CallToolRequestSchema,
  ListToolsRequestSchema 
}
    from "modelcontextprotocol-sdk/types.js";
import fetch from "node-fetch";

// Basic server metadata
const server = new Server({
  name: "fcc-opif-ocif-mcp",
  version: "1.0.0",
  capabilities: {
    tools: {}
  }
});

// Base configuration for OPIF / OCIF
const BASE_URL = process.env.OPIF_BASE_URL || "https://publicfiles.fcc.gov";
const DEFAULT_SERVICE = "tv"; // can be tv|fm|am; tools expose serviceType input

// ------------------------ Low-level helper ------------------------

async function makeRequest(endpoint, params = {}) {
  const url = new URL(`${BASE_URL}${endpoint}`);

  Object.keys(params).forEach((key) => {
    const value = params[key];
    if (value !== undefined && value !== null) {
      if (typeof value === "object") {
        Object.keys(value).forEach((subKey) => {
          const subVal = value[subKey];
          if (subVal !== undefined && subVal !== null) {
            url.searchParams.append(`${key}[${subKey}]`, String(subVal));
          }
        });
      } else {
        url.searchParams.append(key, String(value));
      }
    }
  });

  const response = await fetch(url.toString());

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`API request failed ${response.status} - ${errorText}`);
  }

  return await response.json();
}

// Very simple retry wrapper based on the reliability guidance
async function withRetries(fn, { retries = 2, baseDelayMs = 1000 } = {}) {
  let attempt = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      return await fn();
    } catch (err) {
      attempt += 1;
      if (attempt > retries) {
        throw err;
      }
      const delay = baseDelayMs * Math.pow(2, attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

// ------------------------ Tool registration ------------------------

const tools = [
  {
    name: "opif_global_search",
    description:
      "Search OPIF global facilities across TV, FM, AM, cable, and more. Good entry point from user text to candidate facilities and systems.",
    inputSchema: {
      type: "object",
      properties: {
        searchKey: {
          type: "string",
          description: "URL-encoded search term: city, brand, call sign, operator, etc. Example: new york."
        }
      },
      required: ["searchKey"]
    }
  },
  {
    name: "opif_facility_get_all",
    description:
      "Enumerate all facilities for a given serviceType (tv, fm, am). Useful for seeding facility tables.",
    inputSchema: {
      type: "object",
      properties: {
        serviceType: {
          type: "string",
          enum: ["tv", "fm", "am"],
          description: "Service type: tv, fm, or am."
        }
      },
      required: ["serviceType"]
    }
  },
  {
    name: "opif_facility_detail",
    description:
      "Get facility details for a specific facility ID and serviceType. Treat as the authoritative facility fact record.",
    inputSchema: {
      type: "object",
      properties: {
        serviceType: {
          type: "string",
          enum: ["tv", "fm", "am"],
          description: "Service type: tv, fm, or am."
        },
        facilityId: {
          type: "string",
          description: "Facility entity ID, e.g., 63796."
        }
      },
      required: ["serviceType", "facilityId"]
    }
  },
  {
    name: "opif_ownership_by_facility",
    description:
      "Get ownership applications and history for a given facility ID and serviceType.",
    inputSchema: {
      type: "object",
      properties: {
        serviceType: {
          type: "string",
          enum: ["tv", "fm", "am"],
          description: "Service type: tv, fm, or am."
        },
        facilityId: {
          type: "string",
          description: "Facility entity ID, e.g., 63796."
        }
      },
      required: ["serviceType", "facilityId"]
    }
  },
  {
    name: "opif_frn_relationships",
    description:
      "Given an FRN, return the facilities related to that FRN from OPIF.",
    inputSchema: {
      type: "object",
      properties: {
        frn: {
          type: "string",
          description: "FCC FRN to look up related facilities."
        }
      },
      required: ["frn"]
    }
  }
];

// Advertise tools
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools };
});

// Implement tools
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    let data;

    switch (name) {
      case "opif_global_search": {
        const searchKey = args.searchKey;
        data = await withRetries(() =>
          makeRequest("/api/service/facility/search", { searchKey })
        );
        break;
      }

      case "opif_facility_get_all": {
        const serviceType = args.serviceType || DEFAULT_SERVICE;
        data = await withRetries(() =>
          makeRequest(`/api/service/${serviceType}/facility/getall`)
        );
        break;
      }

      case "opif_facility_detail": {
        const serviceType = args.serviceType || DEFAULT_SERVICE;
        const facilityId = args.facilityId;
        data = await withRetries(() =>
          makeRequest(`/api/service/${serviceType}/facility/id/${facilityId}`)
        );
        break;
      }

      case "opif_ownership_by_facility": {
        const serviceType = args.serviceType || DEFAULT_SERVICE;
        const facilityId = args.facilityId;
        data = await withRetries(() =>
          makeRequest(`/api/service/${serviceType}/ownership/facility/id/${facilityId}`)
        );
        break;
      }

      case "opif_frn_relationships": {
        const frn = args.frn;
        data = await withRetries(() =>
          makeRequest(`/api/service/relationship/frn/${frn}`)
        );
        break;
      }

      default:
        throw new Error(`Unknown tool name: ${name}`);
    }

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(data, null, 2)
        }
      ]
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      content: [
        {
          type: "text",
          text: `Error: ${message}`,
          isError: true
        }
      ]
    };
  }
});

// ------------------------ Bootstrap ------------------------

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("FCC OPIF / OCIF MCP server running on stdio");
}

main().catch((err) => {
  console.error("Fatal error", err);
  process.exit(1);
});