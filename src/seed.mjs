import { randomUUID } from 'node:crypto';

export const demoAccounts = {teacher:'81001',aanaya:'81002',kabir:'81003',coordinator:'81004',outsider:'81005'};
export const demoNames = {teacher:'Anjali Rao',aanaya:'Aanya Sharma',kabir:'Kabir Mehta',
  coordinator:'Meera Iyer',outsider:'Dev Joshi'};

export function seedPilot(domain, ids, {demo = false} = {}) {
  const {get,run,atomic} = domain.store;
  const found = get('SELECT id FROM schools WHERE name=?','Greenfield Public School');
  if (found) throw Error('Greenfield is already seeded in this database. Use the existing accounts or select a fresh DB_PATH.');
  const seeded = atomic(()=>{
    const insertId = (sql,...args)=>Number(run(sql,...args).lastInsertRowid);
    const schoolId = insertId('INSERT INTO schools(name) VALUES (?)','Greenfield Public School');
    const schoolB = insertId('INSERT INTO schools(name) VALUES (?)','Maple Grove School');
    const addClass = (school,name)=>insertId('INSERT INTO classes(school_id,grade,name) VALUES (?,?,?)',school,'Grade 8',name);
    const first = addClass(schoolId,'8A');
    const second = addClass(schoolId,'8B');
    const other = addClass(schoolB,'8A');
    const addPerson = (school,name,id)=>insertId('INSERT INTO people(school_id,name,telegram_id) VALUES (?,?,?)',school,name,id||null);
    const teacher = addPerson(schoolId,demoNames.teacher,ids.teacher);
    const student = addPerson(schoolId,demoNames.aanaya,ids.aanaya);
    const coordinator = addPerson(schoolId,demoNames.coordinator,ids.coordinator);
    const secondTeacher = addPerson(schoolId,'Riya Thomas',null);
    const secondStudent = addPerson(schoolId,'Ishaan Verma',null);
    const outsider = addPerson(schoolB,demoNames.outsider,demo ? ids.outsider : null);
    run("INSERT INTO school_roles VALUES (?,'teacher'),(?,'coordinator'),(?,'teacher'),(?,'teacher')",
      teacher,coordinator,secondTeacher,outsider);
    run("INSERT INTO members VALUES (?,?,'teacher'),(?,?,'student'),(?,?,'teacher'),(?,?,'student'),(?,?,'teacher')",
      first,teacher,first,student,second,secondTeacher,second,secondStudent,other,outsider);
    return {first,second,other,student,teacher};
  });
  const actor = domain.actorByTelegram(ids.teacher);
  const invite = domain.invite(actor,seeded.first,{name:demoNames.kabir,role:'student'},'seed:'+randomUUID());
  return {...seeded, invite, school:'Greenfield Public School'};
}
