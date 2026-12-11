-- When a Port Identity read last included spanning tree, so the Network Map
-- can tell "nothing blocked" from "not read".
ALTER TABLE "PortReadState" ADD COLUMN "stpReadAt" TIMESTAMP(3);
