"""Integrations router — manage MCP tool connections."""

import logging
from uuid import UUID
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import ConnectedTool, ToolStatus
from app.schemas import ConnectedToolCreate, ConnectedToolResponse, AvailableToolInfo
from app.services.auth import get_or_create_local_user
from app.services.mcp.registry import list_available_tools, get_adapter

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/integrations", tags=["Integrations"])


@router.get("/available-tools", response_model=list[AvailableToolInfo])
async def get_available_tools():
    """List all available tool types that can be connected."""
    tools = list_available_tools()
    return tools


@router.get("/connected", response_model=list[ConnectedToolResponse])
async def get_connected_tools(
    db: Session = Depends(get_db),
):
    """List all tools connected by the local user."""
    user = get_or_create_local_user(db)
    tools = db.query(ConnectedTool).filter(
        ConnectedTool.user_id == user.id
    ).order_by(ConnectedTool.created_at.desc()).all()

    result = []
    for tool in tools:
        caps = []
        for c in (tool.capabilities_json or []):
            if isinstance(c, dict) and "name" in c:
                caps.append(c["name"])
            elif isinstance(c, str):
                caps.append(c)
        result.append(ConnectedToolResponse(
            id=tool.id,
            tool_type=tool.tool_type,
            display_name=tool.display_name,
            capabilities=caps,
            status=tool.status,
            config=tool.config_json,
            last_verified_at=tool.last_verified_at,
            created_at=tool.created_at,
        ))
    return result


@router.post("/connect", response_model=ConnectedToolResponse)
async def connect_tool(
    request: ConnectedToolCreate,
    db: Session = Depends(get_db),
):
    """Connect a new MCP tool (no plan limits in local mode)."""
    user = get_or_create_local_user(db)

    # Validate auth config is not empty or a dummy placeholder
    auth_value = request.auth_config
    if isinstance(auth_value, str):
        auth_value = auth_value.strip()
    elif isinstance(auth_value, dict):
        cleaned = {k: str(v).strip() for k, v in auth_value.items() if str(v).strip()}
        auth_value = cleaned if cleaned else None

    placeholder_tokens = {"mock_auth_token", "test_token", "test_token_12345", "{}", "None", ""}
    if not auth_value or (isinstance(auth_value, str) and (auth_value in placeholder_tokens or len(auth_value) < 4)):
        raise HTTPException(
            status_code=400,
            detail=f"API token or credentials are required to connect {request.display_name}. Cannot connect with an empty or placeholder token.",
        )

    # Get adapter to discover capabilities & validate
    try:
        adapter = get_adapter(request.tool_type)
        capabilities = [c.to_dict() for c in adapter.discover_capabilities()]
        if not adapter.validate_connection(request.config or {}, str(auth_value)):
            raise HTTPException(
                status_code=400,
                detail=f"Connection verification failed for {request.display_name}. Please verify your credentials.",
            )
    except ValueError:
        capabilities = []

    from datetime import datetime

    # Check for existing connection and update, or create new
    existing_tool = db.query(ConnectedTool).filter(
        ConnectedTool.user_id == user.id,
        ConnectedTool.tool_type == request.tool_type,
    ).first()

    auth_encrypted = str(auth_value)

    if existing_tool:
        tool = existing_tool
        tool.display_name = request.display_name
        tool.auth_config_encrypted = auth_encrypted
        tool.capabilities_json = capabilities
        tool.status = ToolStatus.CONNECTED
        tool.config_json = request.config
        tool.last_verified_at = datetime.utcnow()
    else:
        tool = ConnectedTool(
            user_id=user.id,
            tool_type=request.tool_type,
            display_name=request.display_name,
            auth_config_encrypted=auth_encrypted,
            capabilities_json=capabilities,
            status=ToolStatus.CONNECTED,
            config_json=request.config,
            last_verified_at=datetime.utcnow(),
        )
        db.add(tool)

    db.commit()
    db.refresh(tool)

    logger.info(f"Connected tool: {tool.display_name} ({tool.tool_type})")

    return ConnectedToolResponse(
        id=tool.id,
        tool_type=tool.tool_type,
        display_name=tool.display_name,
        capabilities=[c["name"] if isinstance(c, dict) and "name" in c else str(c) for c in capabilities],
        status=tool.status,
        config=tool.config_json,
        last_verified_at=tool.last_verified_at,
        created_at=tool.created_at,
    )


@router.delete("/{tool_id}")
async def disconnect_tool(
    tool_id: UUID,
    db: Session = Depends(get_db),
):
    """Disconnect a tool."""
    user = get_or_create_local_user(db)
    tool_id_str = str(tool_id)
    tool = db.query(ConnectedTool).filter(
        ConnectedTool.id == tool_id_str,
        ConnectedTool.user_id == user.id,
    ).first()

    if not tool:
        raise HTTPException(status_code=404, detail="Tool not found")

    tool.status = ToolStatus.DISCONNECTED
    db.commit()

    logger.info(f"Disconnected tool: {tool.display_name}")
    return {"status": "disconnected", "tool_id": str(tool_id)}


@router.get("/{tool_id}/capabilities")
async def get_tool_capabilities(
    tool_id: UUID,
    db: Session = Depends(get_db),
):
    """Get capabilities of a connected tool."""
    tool_id_str = str(tool_id)
    tool = db.query(ConnectedTool).filter(ConnectedTool.id == tool_id_str).first()
    if not tool:
        raise HTTPException(status_code=404, detail="Tool not found")
    return {"tool_type": tool.tool_type, "capabilities": tool.capabilities_json or []}
