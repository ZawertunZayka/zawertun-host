const projectIdPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const labels:Record<string,string>={
 'project.create':'Utworzono projekt',
 'project.start':'Uruchomiono projekt',
 'project.stop':'Zatrzymano projekt',
 'project.restart':'Uruchomiono ponownie projekt',
 'project.delete':'Usunięto projekt',
 'wordpress.install':'Zainstalowano WordPressa',
 'database.create':'Utworzono bazę danych',
 'packages.rebuild':'Zmieniono pakiety projektu',
 'sftp.key':'Zaktualizowano dostęp SFTP',
 'net2ftp.password':'Ustawiono hasło projektu do Net2FTP',
 'net2ftp.revoke':'Wyłączono logowanie do Net2FTP',
 'net2ftp.login':'Zalogowano się do Net2FTP',
 'net2ftp.start':'Uruchomiono dostęp FTP',
 'net2ftp.stop':'Zatrzymano dostęp FTP',
 'terminal.open':'Otwarto terminal projektu',
 'project.member.add':'Dodano współpracownika',
 'project.member.permissions':'Zmieniono uprawnienia współpracownika',
 'project.member.remove':'Usunięto współpracownika',
 'email.verify':'Potwierdzono adres e-mail',
 'login':'Zalogowano się',
 'account.avatar.update':'Zmieniono zdjęcie profilowe',
 'account.avatar.remove':'Usunięto zdjęcie profilowe',
 'support.message':'Wysłano wiadomość do pomocy',
 'terms.accepted':'Zaakceptowano zasady korzystania',
 // Presentation of historical audit records only. The messenger was removed.
 'messenger.group.create':'Utworzono grupę w komunikatorze',
 'messenger.message':'Wysłano wiadomość w komunikatorze',
 'messenger.group.add':'Dodano osobę do grupy',
 'messenger.group.delete':'Usunięto grupę w komunikatorze',
};

export function presentActivity(rows:Array<{id:string;action:string;created_at:Date|string|null}>,accessibleProjectIds:Set<string>){
 return rows.flatMap(row=>{
  const [key,...parts]=row.action.split(':');
  const label=labels[key];if(!label)return [];
  const candidate=parts[0];
  const projectId=candidate&&projectIdPattern.test(candidate)&&accessibleProjectIds.has(candidate)?candidate:null;
  return [{id:row.id,label,created_at:row.created_at,project_id:projectId}];
 });
}
