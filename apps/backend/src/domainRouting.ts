type SluggedProject={id:string;slug:string};

export function apexProjectTarget(projects:SluggedProject[],apexProjectSlug:string):string|null{
 const project=projects.find(item=>item.slug===apexProjectSlug);
 return project?`zh-p-${project.id}:8080`:null;
}
