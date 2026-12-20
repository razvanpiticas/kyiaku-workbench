import type { AgentActions } from "../agent-actions.ts"

const SERVICE = "gateway.fuseki.dev/projectmanagement"

export const fusekiActions: AgentActions = {
  // Left out on purpose: unpublished articles, which come with a private link.
  reads: [
    "get_backlog", "get_board", "get_change_set", "get_dependencies", "get_insight", "get_neighbours", "get_portfolio",
    "get_product_vision", "get_project", "get_project_vocabulary", "get_routine", "get_similar_work_items",
    "get_skill_definition", "get_sprint", "get_work_item", "list_boards", "list_change_sets", "list_comments",
    "list_insights", "list_portfolios", "list_projects", "list_routines", "list_skill_definitions", "list_sprints",
    "list_teams", "list_untyped_links", "list_work_item_links", "list_work_items", "lookup_work_items",
    "preview_sprint_close", "read_article", "run_analytical_query", "search_articles", "search_work_items", "server_info",
  ],
  changes: [
    { tool: "create_work_item", requests: [`POST ${SERVICE}/projects/*/work-items`] },
    { tool: "update_work_item", requests: [`PATCH ${SERVICE}/work-items/*`] },
    { tool: "add_comment", requests: [`POST ${SERVICE}/work-items/*/comments`] },
    // An item moves to another column of its board, or to another place in the order.
    { tool: "transition_work_item", requests: [`POST ${SERVICE}/work-items/*/transition`] },
    { tool: "move_work_item", requests: [`PATCH ${SERVICE}/work-items/*/rank`] },
    { tool: "delete_work_item", requests: [`DELETE ${SERVICE}/work-items/*`], deletes: true },
  ],
  // Renews the member's session.
  background: ["POST fuseki.dev/api/auth/session"],
}
