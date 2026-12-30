import { Router } from "express";
import { authenticate } from "../../middlewares/authenticate.ts";
import { requireAdmin } from "../../middlewares/authorize.ts";
import { appointmentController } from "../appointments/appointment.controller.ts";
import { departmentController } from "../departments/department.controller.ts";
import { doctorController } from "../doctors/doctor.controller.ts";
import { paymentController } from "../payments/payment.controller.ts";
import { adminController } from "./admin.controller.ts";

export const adminRouter = Router();

// Every admin route requires a live non-blocked admin account.
adminRouter.use(authenticate, requireAdmin);

// User management.
adminRouter.get("/users", adminController.listUsers);
adminRouter.get("/users/:userId", adminController.getUserById);
adminRouter.patch("/users/:userId/status", adminController.updateUserStatus);
adminRouter.put("/users/:userId/status", adminController.updateUserStatus);
adminRouter.post("/users/:userId/status", adminController.updateUserStatus);
adminRouter.patch("/users/:userId/role", adminController.updateUserRole);
adminRouter.put("/users/:userId/role", adminController.updateUserRole);
adminRouter.post("/users/:userId/role", adminController.updateUserRole);

// Doctor verification management — thin delegation to existing doctor module logic.
adminRouter.get("/doctors", doctorController.listAdmin);
adminRouter.get("/doctors/pending", adminController.listPendingDoctors);
adminRouter.get("/doctors/:id", doctorController.getAdminById);
adminRouter.patch("/doctors/:id/verify", doctorController.verify);
adminRouter.post("/doctors/:id/verify", doctorController.verify);
adminRouter.patch("/doctors/:id/approve", doctorController.verify);
adminRouter.post("/doctors/:id/approve", doctorController.verify);
adminRouter.patch("/doctors/:id/reject", doctorController.reject);
adminRouter.post("/doctors/:id/reject", doctorController.reject);
adminRouter.patch("/doctors/:id/suspend", doctorController.suspend);
adminRouter.post("/doctors/:id/suspend", doctorController.suspend);
adminRouter.patch("/doctors/:id/reactivate", doctorController.reactivate);
adminRouter.post("/doctors/:id/reactivate", doctorController.reactivate);
adminRouter.patch("/doctors/:id/activate", doctorController.reactivate);
adminRouter.post("/doctors/:id/activate", doctorController.reactivate);

// Department administration — thin delegation to existing department module logic.
adminRouter.get("/departments", departmentController.listAdmin);
adminRouter.get("/departments/:id", adminController.getDepartmentById);
adminRouter.post("/departments", departmentController.create);
adminRouter.patch("/departments/:id", departmentController.update);
adminRouter.put("/departments/:id", departmentController.update);
adminRouter.patch("/departments/:id/deactivate", departmentController.deactivate);
adminRouter.post("/departments/:id/deactivate", departmentController.deactivate);
adminRouter.delete("/departments/:id", departmentController.deactivate);
adminRouter.patch("/departments/:id/activate", departmentController.activate);
adminRouter.post("/departments/:id/activate", departmentController.activate);

// Appointment oversight (read-only views, queries in appointment module).
adminRouter.get("/appointments", appointmentController.listAdmin);
adminRouter.get("/appointments/:id", appointmentController.getAdminById);

// Payment transaction oversight (read-only views, queries in payment module).
adminRouter.get("/payments", paymentController.listAdminPayments);
adminRouter.get("/payments/:paymentId", paymentController.getAdminPaymentById);
