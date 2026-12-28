import { loadEnvironment, redactedEnvironment } from '@trustrail/config'; console.log(JSON.stringify(redactedEnvironment(loadEnvironment()), null, 2));
