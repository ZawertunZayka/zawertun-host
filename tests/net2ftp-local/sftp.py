import os,asyncio,asyncssh,secrets
class Server(asyncssh.SSHServer):
    def password_auth_supported(self): return True
    def validate_password(self,user,pwd):return user=='net2ftp' and secrets.compare_digest(pwd,open('sftp-password').read().strip())
async def main():
    await asyncssh.create_server(Server,'127.0.0.1',2222,server_host_keys=[asyncssh.generate_private_key('ssh-ed25519')],sftp_factory=lambda chan:asyncssh.SFTPServer(chan,chroot=os.path.abspath('jail')))
    await asyncio.Future()
asyncio.run(main())
