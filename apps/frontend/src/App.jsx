import { RouterProvider } from 'react-router-dom'
import { ToastsProvider } from './components/common/Toasts'
import { appRouter } from './routes/AppRoutes.jsx'
import { JobsProvider } from './features/jobs/context/JobsContext.jsx'
import { BuilderDrawSchedulesProvider } from './features/builder-draw-schedules/context/BuilderDrawSchedulesContext.jsx'
import { DrawInvoicePackagesProvider } from './features/draw-invoice/context/DrawInvoicePackagesContext.jsx'
import { BuildersProvider } from './features/builders/context/BuildersContext.jsx'
import { PeopleProvider } from './features/people/context/PeopleContext.jsx'
import { BuilderContactsProvider } from './features/builder-contacts/context/BuilderContactsContext.jsx'
import { AuthProvider } from './features/auth/context/AuthProvider.jsx'
import { CustomerServiceCalendarProvider } from './features/customer-service/context/CustomerServiceCalendarContext.jsx'
import { ProductionActivitiesProvider } from './features/calendar/context/ProductionActivitiesContext.jsx'

export default function App() {
  return (
    <AuthProvider>
      {/* Over every other provider: they tell what they save. */}
      <ToastsProvider>
        <BuildersProvider>
          <PeopleProvider>
            <BuilderContactsProvider>
              <JobsProvider>
                <ProductionActivitiesProvider>
                  <BuilderDrawSchedulesProvider>
                    <DrawInvoicePackagesProvider>
                      <CustomerServiceCalendarProvider>
                        <RouterProvider router={appRouter} />
                      </CustomerServiceCalendarProvider>
                    </DrawInvoicePackagesProvider>
                  </BuilderDrawSchedulesProvider>
                </ProductionActivitiesProvider>
              </JobsProvider>
            </BuilderContactsProvider>
          </PeopleProvider>
        </BuildersProvider>
      </ToastsProvider>
    </AuthProvider>
  )
}
