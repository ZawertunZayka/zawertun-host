import {sql} from './db.js';

export async function maintainPlatformData(){
 await sql`delete from audit_logs where created_at<now()-interval '90 days'`;
 await sql`delete from abuse_reports where status in ('resolved','dismissed') and updated_at<now()-interval '180 days'`;
 await sql`delete from security_events where delivered_at<now()-interval '30 days'`;
}
