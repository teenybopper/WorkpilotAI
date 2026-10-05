"""Microsoft Teams Calendar MCP tool adapter."""

import logging
from app.services.mcp.base import MCPToolAdapter, ToolCapability

logger = logging.getLogger(__name__)


class TeamsCalendarAdapter(MCPToolAdapter):
    tool_type = "teams_calendar"
    display_name = "Microsoft Teams Calendar"
    description = "Schedule Microsoft Teams meetings and sync Outlook calendar events"
    auth_type = "oauth"

    def discover_capabilities(self) -> list[ToolCapability]:
        return [
            ToolCapability(
                "schedule_meeting",
                "Schedule a Microsoft Teams follow-up meeting with participants",
                ["schedule_meeting"],
            ),
        ]

    def execute(self, action_type: str, payload: dict, tool_config: dict, auth_config: str | None) -> dict:
        if action_type == "schedule_meeting":
            title = payload.get("title", "Teams Follow-up Meeting")
            participants = payload.get("participants", [])
            proposed_time = payload.get("proposed_time", "TBD")
            purpose = payload.get("purpose", "")

            logger.info(f"[TeamsCalendar] Scheduling Teams meeting '{title}' with {participants} at {proposed_time}")

            return {
                "action": "schedule_meeting",
                "title": title,
                "participants": participants,
                "proposed_time": proposed_time,
                "purpose": purpose,
                "event_id": f"teams_evt_{title.lower().replace(' ', '_')[:20]}",
                "join_web_url": f"https://teams.microsoft.com/l/meetup-join/simulated_{title.lower().replace(' ', '_')[:12]}",
                "status": "simulated",
                "message": f"Successfully scheduled Teams meeting '{title}' for {proposed_time}.",
            }

        return {"status": "unsupported", "message": f"Action type '{action_type}' not supported by Teams Calendar adapter"}

    def validate_connection(self, tool_config: dict, auth_config: str | None) -> bool:
        if not auth_config or str(auth_config).strip() in ("", "mock_auth_token", "test_token", "{}"):
            return False
        # If client_id or tenant_id are in config, verify they are non-empty
        if tool_config and isinstance(tool_config, dict):
            client_id = tool_config.get("client_id", "").strip()
            tenant_id = tool_config.get("tenant_id", "").strip()
            if not client_id or not tenant_id:
                return False
        return True

    def get_config_fields(self) -> list[dict]:
        return [
            {"name": "client_id", "type": "string", "required": True, "description": "Azure AD Application (Client) ID"},
            {"name": "tenant_id", "type": "string", "required": True, "description": "Azure AD Directory (Tenant) ID"},
            {"name": "client_secret", "type": "secret", "required": True, "description": "Azure AD Client Secret or Token"},
            {"name": "user_email", "type": "email", "required": False, "description": "Organizer Outlook / Teams Email address (optional)"},
        ]
