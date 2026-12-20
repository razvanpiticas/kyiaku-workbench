import type { AgentActions } from "../agent-actions.ts"

const SERVICE = "gateway.mentat.business/business-intelligence"

export const mentatActions: AgentActions = {
  // Left out on purpose: unpublished articles, which come with a private link, and the scanner, which is its operator's.
  reads: [
    "boot_agent", "get_agent", "get_agent_document", "get_block", "get_canvas", "get_competitor_record",
    "get_customer_segment", "get_entry", "get_experiment", "get_experiment_definition", "get_gate_status", "get_history",
    "get_hypothesis", "get_ideation", "get_insight", "get_landing_page_document", "get_neighbours",
    "get_operation_definition", "get_operation_package", "get_procedure", "get_product", "get_project", "get_project_state",
    "get_roadmap", "get_routine", "get_run", "get_value_proposition", "get_work_item", "get_world_change", "get_world_news",
    "get_world_word", "list_activity", "list_agent_documents", "list_agents", "list_charter_documents", "list_decisions",
    "list_experiment_definitions", "list_gate_evaluations", "list_goals", "list_insights", "list_operation_definitions",
    "list_pivot_definitions", "list_portfolios", "list_projects", "list_routines", "list_runs", "list_untyped_links",
    "list_work_items", "list_world_forces", "list_world_openings", "read_article", "run_analytical_query", "search",
    "search_articles", "search_world", "server_info",
  ],
  // A customer segment is an entry too.
  changes: [
    { tool: "add_entry", requests: [`POST ${SERVICE}/projects/*/entries`] },
    { tool: "update_entry", requests: [`PATCH ${SERVICE}/projects/*/entries/*`, `PUT ${SERVICE}/projects/*/entries/*/status`] },
    { tool: "delete_entry", requests: [`DELETE ${SERVICE}/projects/*/entries/*`], deletes: true },
  ],
  background: [
    // Renews the member's session.
    "POST mentat.business/api/auth/session",
    // Remembers the project the member looked at last.
    `PUT ${SERVICE}/me/selection`,
  ],
}
