export type ProjectUiPermission='files'|'project_control'|'terminal'|'logs'|'databases'|'sftp';
export type ProjectAccessSummary={is_owner:boolean;permissions?:Partial<Record<ProjectUiPermission,boolean>>};

export function canShowProjectAction(access:ProjectAccessSummary,permission:ProjectUiPermission):boolean{
 return access.is_owner||access.permissions?.[permission]===true;
}

export function canManageProjectMembers(access:ProjectAccessSummary):boolean{
 return access.is_owner;
}
