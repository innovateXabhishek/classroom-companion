// Recorded-response fixture for deterministic smoke tests. This module is never loaded by npm start.
export async function demoCompletion(mode,data) {
  const phrase = data.text?.trim().toLowerCase();
  if (mode==='assignment') {
    const responses = {
      'do exercise 4.2 q1 to q8 by tomorrow evening. those who did the extra sheet can skip q8.':{
        title:'Exercise 4.2',instructions:'Complete questions 1–8. If you did the extra sheet, you can skip question 8.',
        deadline:'tomorrow evening',confidence:.99,question:null},
      'finish the lab report by next friday.':{
        title:'Lab report',instructions:'Finish the lab report.',deadline:'next friday',confidence:.98,question:null}
    };
    return responses[phrase] || {confidence:.31,question:'What should students do and when is it due?'};
  }
  if (mode==='progress') {
    const responses = {
      'i finished questions one through four.':{status:'in_progress',note:'Finished questions 1–4.',confidence:.98},
      'i’m stuck on question 5. i don’t understand which formula to use.':{
        status:'blocked',note:'Needs help choosing the formula for question 5.',confidence:.99},
      "i'm stuck on question 5. i don't understand which formula to use.":{
        status:'blocked',note:'Needs help choosing the formula for question 5.',confidence:.99}
    };
    return responses[phrase] || {status:null,confidence:.3};
  }
  if (mode==='summary') return {text:data.counts.blocked ?
    'Start with the students who have asked for help. Then check in with anyone who has been quiet.' :
    data.counts.review ? 'Open the submitted work and send feedback while the assignment is still fresh.' :
    'Check recently updated work and follow up where a student has not replied.'};
  if (mode==='reminder') return {text:({
    blocked:'Tell your teacher which step is holding you up so they can help you move forward.',
    silent:'Please acknowledge the assignment so your teacher knows you received it.',
    due:'Share your work or send a quick update when you can.',
    overdue:'If you need extra time, let your teacher know what is holding up your work.',
    revision:'Open your feedback and send the revised work when it is ready.'
  })[data.reason]};
  throw Error('unknown_demo_mode');
}
